import { afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import type { Model } from "@oh-my-pi/pi-ai";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { resetSettingsForTest, Settings, settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { ModelThresholdsSubmenu } from "@oh-my-pi/pi-coding-agent/modes/components/settings-selector";
import { initTheme } from "@oh-my-pi/pi-coding-agent/modes/theme/theme";

const PERCENT_PATH = "compaction.thresholdPercentByModel";
const TOKENS_PATH = "compaction.thresholdTokensByModel";

beforeAll(async () => {
	await initTheme();
});

beforeEach(async () => {
	resetSettingsForTest();
	await Settings.init({ inMemory: true });
});

afterEach(() => {
	resetSettingsForTest();
});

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
	submenu: ModelThresholdsSubmenu;
	changes: Array<{ path: string; value: Record<string, number> }>;
	cancels: () => number;
	text: () => string;
	press: (...keys: string[]) => void;
	type: (input: string) => void;
}

function createSubmenu(models: ReadonlyArray<Model> = MODELS): Harness {
	const changes: Array<{ path: string; value: Record<string, number> }> = [];
	let cancelCount = 0;
	const submenu = new ModelThresholdsSubmenu(
		models,
		(path, value) => changes.push({ path, value }),
		() => {
			cancelCount++;
		},
	);
	const strip = (line: string): string => line.replace(/\x1b\[[0-9;]*m/g, "");
	return {
		submenu,
		changes,
		cancels: () => cancelCount,
		text: () => submenu.render(100).map(strip).join("\n"),
		press: (...keys: string[]) => {
			for (const key of keys) submenu.handleInput(key);
		},
		type: (input: string) => {
			for (const ch of input) submenu.handleInput(ch);
		},
	};
}

function percentRecord(): Record<string, number> {
	return settings.get(PERCENT_PATH) as Record<string, number>;
}

function tokensRecord(): Record<string, number> {
	return settings.get(TOKENS_PATH) as Record<string, number>;
}

describe("ModelThresholdsSubmenu", () => {
	it("writes a percent preset through the model picker and clears the same selector's token override", () => {
		settings.set(TOKENS_PATH, { "openai-codex/gpt-5.6-sol": 150000 });
		const h = createSubmenu();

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
		const h = createSubmenu();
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
		const h = createSubmenu();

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
		const h = createSubmenu();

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
		const h = createSubmenu();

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
		const h = createSubmenu();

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
		const h = createSubmenu([]);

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
		const h = createSubmenu();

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
		settings.set(PERCENT_PATH, {
			"bad/zero": 0,
			"bad/over": 150,
			"bad/nan": Number.NaN,
			"bad/string": "high",
			"good/percent": 55,
		} as unknown as Record<string, number>);
		settings.set(TOKENS_PATH, {
			"bad/negative": -5,
			"good/tokens": 90000.7,
		} as unknown as Record<string, number>);

		const h = createSubmenu();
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
		expect(h.cancels()).toBe(0);
		expect(h.text()).toContain("good/percent");
	});
});
