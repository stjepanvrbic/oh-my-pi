import { describe, expect, it } from "bun:test";
import { resolveThresholdTokens, shouldCompact } from "@oh-my-pi/pi-agent-core/compaction/compaction";
import {
	applyModelCompactionOverrides,
	normalizeModelThresholdRecord,
	validateModelThresholdRecord,
} from "@oh-my-pi/pi-coding-agent/config/settings";
import type { CompactionSettings } from "@oh-my-pi/pi-coding-agent/config/settings-schema";

function makeSettings(overrides: Partial<CompactionSettings> = {}): CompactionSettings {
	return {
		enabled: true,
		strategy: "context-full",
		thresholdPercent: -1,
		thresholdTokens: -1,
		thresholdPercentByModel: {},
		thresholdTokensByModel: {},
		reserveTokens: undefined,
		keepRecentTokens: 20000,
		midTurnEnabled: false,
		handoffSaveToDisk: false,
		autoContinue: false,
		remoteEnabled: false,
		remoteEndpoint: undefined,
		remoteStreamingV2Enabled: false,
		v2RetainedMessageBudget: 0,
		idleEnabled: false,
		idleThresholdTokens: 0,
		idleTimeoutSeconds: 0,
		supersedeReads: false,
		dropUseless: false,
		...overrides,
	};
}

const SOL = { provider: "openai-codex", id: "gpt-5.6-sol" };

describe("applyModelCompactionOverrides", () => {
	it("returns the same reference for null/undefined model", () => {
		const settings = makeSettings({ thresholdPercentByModel: { "openai-codex/gpt-5.6-sol": 95 } });
		expect(applyModelCompactionOverrides(settings, null)).toBe(settings);
		expect(applyModelCompactionOverrides(settings, undefined)).toBe(settings);
	});

	it("returns the same reference when both records are empty", () => {
		const settings = makeSettings({ thresholdTokens: 100000, thresholdPercent: 70 });
		expect(applyModelCompactionOverrides(settings, SOL)).toBe(settings);
	});

	it("per-model percent 95 beats global thresholdTokens 100000: 220000 window resolves to 209000", () => {
		const settings = makeSettings({
			thresholdTokens: 100000,
			thresholdPercentByModel: { "openai-codex/gpt-5.6-sol": 95 },
		});
		const effective = applyModelCompactionOverrides(settings, SOL);
		expect(effective).not.toBe(settings);
		expect(effective.thresholdPercent).toBe(95);
		expect(effective.thresholdTokens).toBe(-1);
		expect(resolveThresholdTokens(220000, effective)).toBe(209000);
	});

	it("per-model tokens beats global percent and the same model's percent override", () => {
		const settings = makeSettings({
			thresholdPercent: 70,
			thresholdPercentByModel: { "openai-codex/gpt-5.6-sol": 95 },
			thresholdTokensByModel: { "openai-codex/gpt-5.6-sol": 150000 },
		});
		const effective = applyModelCompactionOverrides(settings, SOL);
		expect(effective.thresholdTokens).toBe(150000);
		expect(effective.thresholdPercent).toBe(-1);
		expect(resolveThresholdTokens(220000, effective)).toBe(150000);
	});

	it("matches selectors exactly by provider/id", () => {
		const settings = makeSettings({
			thresholdPercentByModel: {
				"anthropic/gpt-5.6-sol": 95, // same id, wrong provider
				"gpt-5.6-sol": 95, // bare id never matches
			},
			thresholdTokensByModel: { "openai-codex/gpt-5.6-sol-mini": 150000 }, // different id
		});
		expect(applyModelCompactionOverrides(settings, SOL)).toBe(settings);
	});

	it("ignores invalid record entries so they fall through to globals", () => {
		for (const invalid of [0, 100, -5, Number.NaN, "95" as unknown as number]) {
			const settings = makeSettings({
				thresholdTokens: 100000,
				thresholdPercentByModel: { "openai-codex/gpt-5.6-sol": invalid },
			});
			expect(applyModelCompactionOverrides(settings, SOL)).toBe(settings);
		}
		for (const invalid of [0, -5, Number.NaN, "150000" as unknown as number]) {
			const settings = makeSettings({
				thresholdTokens: 100000,
				thresholdTokensByModel: { "openai-codex/gpt-5.6-sol": invalid },
			});
			expect(applyModelCompactionOverrides(settings, SOL)).toBe(settings);
		}
	});

	it("invalid tokens entry falls through to the same model's valid percent entry", () => {
		const settings = makeSettings({
			thresholdTokens: 100000,
			thresholdPercentByModel: { "openai-codex/gpt-5.6-sol": 95 },
			thresholdTokensByModel: { "openai-codex/gpt-5.6-sol": Number.NaN },
		});
		const effective = applyModelCompactionOverrides(settings, SOL);
		expect(effective.thresholdPercent).toBe(95);
		expect(effective.thresholdTokens).toBe(-1);
	});

	it("shouldCompact stays false at the overridden threshold and fires one token past it", () => {
		const settings = makeSettings({
			thresholdTokens: 100000,
			thresholdPercentByModel: { "openai-codex/gpt-5.6-sol": 95 },
		});
		const effective = applyModelCompactionOverrides(settings, SOL);
		expect(shouldCompact(209000, 220000, effective)).toBe(false);
		expect(shouldCompact(209001, 220000, effective)).toBe(true);
	});
});

describe("normalizeModelThresholdRecord", () => {
	it("floors float values", () => {
		expect(normalizeModelThresholdRecord({ "openai-codex/gpt-5.6-sol": 95.7 }, "percent")).toEqual({
			"openai-codex/gpt-5.6-sol": 95,
		});
		expect(normalizeModelThresholdRecord({ "openai-codex/gpt-5.6-sol": 200000.9 }, "tokens")).toEqual({
			"openai-codex/gpt-5.6-sol": 200000,
		});
	});

	it("drops out-of-range and non-number entries", () => {
		expect(
			normalizeModelThresholdRecord(
				{
					"a/zero": 0,
					"a/hundred": 100,
					"a/negative": -5,
					"a/nan": Number.NaN,
					"a/string": "95",
					"a/min": 1,
					"a/max": 99,
					"a/ok": 50,
				},
				"percent",
			),
		).toEqual({ "a/min": 1, "a/max": 99, "a/ok": 50 });
		expect(
			normalizeModelThresholdRecord(
				{ "a/zero": 0, "a/negative": -5, "a/nan": Number.NaN, "a/string": "1", "a/ok": 1 },
				"tokens",
			),
		).toEqual({ "a/ok": 1 });
	});

	it("returns empty record for non-object input", () => {
		expect(normalizeModelThresholdRecord(null, "percent")).toEqual({});
		expect(normalizeModelThresholdRecord([95], "tokens")).toEqual({});
		expect(normalizeModelThresholdRecord("nope", "percent")).toEqual({});
	});
});

describe("validateModelThresholdRecord", () => {
	it("throws listing every offending percent selector", () => {
		expect(() => validateModelThresholdRecord({ "a/bad": 100, "b/worse": 0, "c/ok": 50 }, "percent")).toThrow(
			"Per-model threshold percent must be 1-99: a/bad, b/worse",
		);
	});

	it("throws listing every offending tokens selector", () => {
		expect(() =>
			validateModelThresholdRecord({ "a/bad": -5, "b/worse": Number.NaN, "c/ok": 150000 }, "tokens"),
		).toThrow("Per-model threshold tokens must be positive numbers: a/bad, b/worse");
	});

	it("accepts percent endpoints and floors valid records", () => {
		expect(validateModelThresholdRecord({ "a/min": 1, "b/max": 99, "c/floored": 95.7 }, "percent")).toEqual({
			"a/min": 1,
			"b/max": 99,
			"c/floored": 95,
		});
		expect(validateModelThresholdRecord({ "a/one": 200000.9 }, "tokens")).toEqual({ "a/one": 200000 });
	});
});
