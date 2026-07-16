import { afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import type { Model } from "@oh-my-pi/pi-ai";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { resetSettingsForTest, Settings, settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { SettingsSelectorComponent } from "@oh-my-pi/pi-coding-agent/modes/components/settings-selector";
import { initTheme } from "@oh-my-pi/pi-coding-agent/modes/theme/theme";

const PERCENT_PATH = "compaction.thresholdPercentByModel";
const TOKENS_PATH = "compaction.thresholdTokensByModel";

beforeAll(async () => {
	await initTheme();
});

let geometryStub: { restore(): void } | undefined;

beforeEach(async () => {
	resetSettingsForTest();
	await Settings.init({ inMemory: true });
	geometryStub = stubStdoutGeometry(120);
});

afterEach(() => {
	resetSettingsForTest();
	geometryStub?.restore();
	geometryStub = undefined;
});

function stubStdoutGeometry(cols: number): { restore(): void } {
	const rowsDesc = Object.getOwnPropertyDescriptor(process.stdout, "rows");
	const colsDesc = Object.getOwnPropertyDescriptor(process.stdout, "columns");
	const rows = 40;
	Object.defineProperty(process.stdout, "rows", { configurable: true, get: () => rows, set: () => {} });
	Object.defineProperty(process.stdout, "columns", { configurable: true, get: () => cols, set: () => {} });
	const restoreOne = (key: "rows" | "columns", desc: PropertyDescriptor | undefined) => {
		if (desc) Object.defineProperty(process.stdout, key, desc);
		else Object.defineProperty(process.stdout, key, { configurable: true, value: undefined, writable: true });
	};
	return {
		restore() {
			restoreOne("rows", rowsDesc);
			restoreOne("columns", colsDesc);
		},
	};
}

function fakeModel(provider: string, id: string): Model {
	return buildModel({
		provider,
		id,
		name: `${provider}/${id}`,
		api: "openai-completions",
		baseUrl: `https://${provider}.example.com`,
		reasoning: false,
		input: ["text"],
		cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 220000,
		maxTokens: 8192,
	});
}

// Two providers deliberately share a model id: selectors are exact provider/id keys.
const MODELS: Model[] = [
	fakeModel("openai-codex", "gpt-5.6-sol"),
	fakeModel("openai", "gpt-5.6-sol"),
	fakeModel("anthropic", "claude-sonnet-4"),
];

const UP = "\x1b[A";
const DOWN = "\x1b[B";
const ENTER = "\n";
const ESC = "\x1b";

interface Harness {
	changes: Array<{ path: string; value: Record<string, number> }>;
	text: () => string;
	press: (...keys: string[]) => void;
	type: (input: string) => void;
}

/**
 * Drive the real settings component: search doubles as navigation, so typing
 * the row label jumps to the per-model thresholds setting and Enter opens its
 * editor in place. Everything below then exercises the same wiring the TUI uses.
 */
function openThresholds(models: ReadonlyArray<Model> = MODELS): Harness {
	const changes: Array<{ path: string; value: Record<string, number> }> = [];
	const comp = new SettingsSelectorComponent(
		{
			availableThinkingLevels: [],
			thinkingLevel: undefined,
			availableThemes: ["dark"],
			models,
			providers: [],
			cwd: process.cwd(),
		},
		{
			onChange: (path, value) => changes.push({ path, value: value as Record<string, number> }),
			onCancel: () => {},
		},
	);
	const strip = (line: string): string => line.replace(/\x1b\[[0-9;]*m/g, "");
	const h: Harness = {
		changes,
		text: () => comp.render(120).map(strip).join("\n"),
		press: (...keys: string[]) => {
			for (const key of keys) comp.handleInput(key);
		},
		type: (input: string) => {
			for (const ch of input) comp.handleInput(ch);
		},
	};
	h.type("per-model compaction thresholds");
	h.press(ENTER);
	expect(h.text()).toContain("Add model override…");
	return h;
}

function percentRecord(): Record<string, number> {
	return settings.get(PERCENT_PATH) as Record<string, number>;
}

function tokensRecord(): Record<string, number> {
	return settings.get(TOKENS_PATH) as Record<string, number>;
}

describe("SettingsSelectorComponent per-model thresholds", () => {
	it("writes a percent preset through the model picker and clears the same selector's token override", () => {
		settings.set(TOKENS_PATH, { "openai-codex/gpt-5.6-sol": 150000 });
		const h = openThresholds();

		// Existing override renders with its token value (tokens win the description).
		expect(h.text()).toContain("openai-codex/gpt-5.6-sol");
		expect(h.text()).toContain("150000 tokens");

		// List: [selector, Add model override…]. Open the picker and search by
		// full selector so only the codex-provider twin matches, not openai/gpt-5.6-sol.
		h.press(DOWN, ENTER);
		expect(h.text()).toContain("Add Model Override");
		h.type("openai-codex/gpt-5.6-sol");
		h.press(ENTER);

		// Editor pre-selects "Custom tokens…" (last option, index 14) because a
		// token override exists; two steps up lands on the 95% preset (index 12).
		expect(h.text()).toContain("openai-codex/gpt-5.6-sol");
		h.press(UP, UP, ENTER);

		expect(percentRecord()).toEqual({ "openai-codex/gpt-5.6-sol": 95 });
		expect(tokensRecord()).toEqual({});
		expect(h.changes.map(c => c.path)).toEqual([PERCENT_PATH, TOKENS_PATH]);

		// Back on the list, the row now shows the percent form.
		const after = h.text();
		expect(after).toContain("openai-codex/gpt-5.6-sol");
		expect(after).toContain("95% of context");
		expect(after).not.toContain("150000 tokens");
	});

	it("writes custom tokens and clears the same selector's percent override", () => {
		settings.set(PERCENT_PATH, { "openai/gpt-5.6-sol": 95 });
		const h = openThresholds();
		expect(h.text()).toContain("95% of context");

		// Open the configured selector (index 0). The 95 preset is pre-selected
		// (index 12); two steps down reaches "Custom tokens…" (index 14).
		h.press(ENTER);
		expect(h.text()).toContain("Custom tokens…");
		h.press(DOWN, DOWN, ENTER);
		expect(h.text()).toContain("Custom Token Limit: openai/gpt-5.6-sol");
		h.type("200000");
		h.press(ENTER);

		expect(tokensRecord()).toEqual({ "openai/gpt-5.6-sol": 200000 });
		expect(percentRecord()).toEqual({});
		expect(h.text()).toContain("200000 tokens");
	});

	it("Use default removes only the chosen selector", () => {
		settings.set(PERCENT_PATH, { "anthropic/claude-sonnet-4": 50, "openai/gpt-5.6-sol": 80 });
		settings.set(TOKENS_PATH, {
			"anthropic/claude-sonnet-4": 120000,
			"openai-codex/gpt-5.6-sol": 130000,
		});
		const h = openThresholds();

		// Both override kinds exist for anthropic, so tokens win and the editor
		// pre-selects "Custom tokens…". One step down wraps to "Use default".
		h.press(ENTER);
		expect(h.text()).toContain("anthropic/claude-sonnet-4");
		h.press(DOWN, ENTER);

		expect(percentRecord()).toEqual({ "openai/gpt-5.6-sol": 80 });
		expect(tokensRecord()).toEqual({ "openai-codex/gpt-5.6-sol": 130000 });
		const after = h.text();
		expect(after).not.toContain("anthropic/claude-sonnet-4");
		expect(after).toContain("openai/gpt-5.6-sol");
		expect(after).toContain("80% of context");
	});

	it("clear-all empties both records", () => {
		settings.set(PERCENT_PATH, { "anthropic/claude-sonnet-4": 50 });
		settings.set(TOKENS_PATH, { "openai-codex/gpt-5.6-sol": 120000 });
		const h = openThresholds();

		const listed = h.text();
		expect(listed).toContain("anthropic/claude-sonnet-4");
		expect(listed).toContain("openai-codex/gpt-5.6-sol");
		expect(listed).toContain("Clear all overrides");

		// Items: [anthropic, openai-codex, Add, Clear all]; Up from index 0 wraps to the last item.
		h.press(UP, ENTER);

		expect(percentRecord()).toEqual({});
		expect(tokensRecord()).toEqual({});
		const after = h.text();
		expect(after).not.toContain("anthropic/claude-sonnet-4");
		expect(after).not.toContain("openai-codex/gpt-5.6-sol");
		expect(after).not.toContain("Clear all overrides");
		expect(after).toContain("Add model override…");
	});

	it("rejects invalid custom percent without writing", () => {
		const h = openThresholds();

		h.press(ENTER);
		h.type("openai-codex/gpt-5.6-sol");
		h.press(ENTER);
		// "Use default" is selected; two steps up wrap to "Custom percent…".
		h.press(UP, UP, ENTER);
		expect(h.text()).toContain("Custom Percent: openai-codex/gpt-5.6-sol");
		h.type("150");
		h.press(ENTER);

		expect(h.text()).toContain("Percent must be an integer from 1 to 99.");
		expect(percentRecord()).toEqual({});
		expect(tokensRecord()).toEqual({});
		expect(h.changes).toEqual([]);
	});

	it("empty custom input returns to the editor without clearing another override kind", () => {
		settings.set(TOKENS_PATH, { "openai-codex/gpt-5.6-sol": 150000 });
		const h = openThresholds();

		h.press(ENTER);
		// "Custom tokens…" is selected; one step up opens empty "Custom percent…".
		h.press(UP, ENTER);
		expect(h.text()).toContain("Empty field returns to options");
		expect(h.text()).toContain("Custom Percent: openai-codex/gpt-5.6-sol");
		h.press(ENTER);

		expect(h.text()).toContain("Choose when this model should trigger compaction.");
		expect(percentRecord()).toEqual({});
		expect(tokensRecord()).toEqual({ "openai-codex/gpt-5.6-sol": 150000 });
		expect(h.changes).toEqual([]);
	});

	it("validates a raw selector when no models are available", () => {
		const h = openThresholds([]);

		h.press(ENTER);
		expect(h.text()).toContain("Enter an exact provider/model-id selector.");
		expect(h.text()).toContain("Empty field returns to overrides");
		h.type("bare-model");
		h.press(ENTER);

		expect(h.text()).toContain("Model selector must be provider/model-id.");
		expect(h.changes).toEqual([]);
		h.press(ESC);
		expect(h.text()).toContain("Add model override…");
	});

	it("renders and edits a configured selector that is absent from the available models", () => {
		settings.set(PERCENT_PATH, { "ghost-provider/retired-model": 42 });
		const h = openThresholds();

		const listed = h.text();
		expect(listed).toContain("ghost-provider/retired-model");
		expect(listed).toContain("42% of context");

		// 42 matches no preset, so the editor pre-selects "Custom percent…"
		// (index 13); one step up lands on the 95% preset.
		h.press(ENTER);
		expect(h.text()).toContain("ghost-provider/retired-model");
		h.press(UP, ENTER);

		expect(percentRecord()).toEqual({ "ghost-provider/retired-model": 95 });
		expect(h.text()).toContain("95% of context");
	});

	it("normalizes malformed persisted record values out of the list without crashing", () => {
		const junkPercent = {
			"bad/zero": 0,
			"bad/over": 150,
			"bad/nan": Number.NaN,
			"bad/string": "high",
			"good/percent": 55,
		} as unknown as Record<string, number>;
		const junkTokens = {
			"bad/negative": -5,
			"good/tokens": 90000.7,
		} as unknown as Record<string, number>;
		settings.set(PERCENT_PATH, junkPercent);
		settings.set(TOKENS_PATH, junkTokens);

		const h = openThresholds();
		const listed = h.text();
		expect(listed).toContain("good/percent");
		expect(listed).toContain("55% of context");
		expect(listed).toContain("good/tokens");
		// Fractional persisted values floor at read time.
		expect(listed).toContain("90000 tokens");
		expect(listed).not.toContain("bad/zero");
		expect(listed).not.toContain("bad/over");
		expect(listed).not.toContain("bad/nan");
		expect(listed).not.toContain("bad/string");
		expect(listed).not.toContain("bad/negative");

		// Malformed entries are also invisible to the editor flow: clearing the
		// good percent selector leaves the persisted junk untouched but unlisted.
		h.press(ENTER); // sorted: good/percent before good/tokens
		expect(h.text()).toContain("good/percent");
		h.press(ESC); // editor cancels back to the list without writing
		expect(h.text()).toContain("good/percent");
		// Browsing and cancelling never rewrites the records: the raw junk persists.
		expect(percentRecord()).toEqual(junkPercent);
		expect(tokensRecord()).toEqual(junkTokens);
	});
});
