/**
 * The confirm fields every preview answers, built once so the plugin's actions cannot drift (contract §8).
 *
 * A preview answers `{ method, output, reaches?, changes, cost, trust }` and nothing else: the register mints the
 * `planId` and adds it, and a host shows `reaches` and `changes` on its one confirm screen. An action's `input` is its
 * plan's input plus the account selector, so the two are built from the same schemas here.
 */
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { failure } from "../errors.ts"

/** One party an action reaches, as the confirm screen names it. */
export const PARTY: JsonSchema = {
  type: "object",
  properties: { id: { type: "string", minLength: 1, maxLength: 320 }, label: { type: "string", maxLength: 200 } },
  required: ["id"],
  additionalProperties: false,
}

/** The account property every action's input carries, beside the properties its plan takes. */
export const ACCOUNT_PROPERTY: JsonSchema = {
  type: "string",
  title: "Account",
  description: "The account alias, such as work; omit it when the plugin has one account.",
}

/**
 * A preview's answer schema: its method, its own output, the changes it names, its cost and its trust, and `reaches`
 * only for an action that names who it reaches. `extra` adds the fields the commit checks its plan with.
 */
export function previewSchema(method: string, output: JsonSchema, options: { reaches?: boolean; extra?: Readonly<Record<string, JsonSchema>> } = {}): JsonSchema {
  const extra = options.extra ?? {}
  const properties: Record<string, JsonSchema> = {
    method: { type: "string", enum: [method] },
    output,
    ...(options.reaches === true ? { reaches: { type: "array", minItems: 1, maxItems: 20, items: PARTY } } : {}),
    changes: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 500 } },
    cost: { type: "string" },
    trust: { type: "string", enum: ["untrusted"] },
    ...extra,
  }
  return {
    type: "object",
    properties,
    required: ["method", "output", ...(options.reaches === true ? ["reaches"] : []), "changes", "cost", "trust", ...Object.keys(extra)],
    additionalProperties: false,
  }
}

/** An action's input: its plan's properties, plus the account selector the register also takes. */
export function actionInput(input: JsonSchema): JsonSchema {
  const properties = typeof input["properties"] === "object" && input["properties"] !== null ? (input["properties"] as Readonly<Record<string, JsonSchema>>) : {}
  const required = Array.isArray(input["required"]) ? (input["required"] as readonly string[]) : []
  return {
    type: "object",
    properties: { account: ACCOUNT_PROPERTY, ...properties },
    ...(required.length === 0 ? {} : { required }),
    additionalProperties: false,
  }
}

/** A refusal for a stored plan that is not the one this action's preview answered. */
export function planRefusal(method: string) {
  return failure("PLAN_INVALID", `the stored plan is not the preview plan_${method} answered`, "Plan the change again, then commit the new planId.")
}

/**
 * A stored plan, checked to be the preview `method` answered for `account`. A plan belongs to the method that made it
 * and to the account that confirmed it, so a commit never runs one account's change under another's.
 */
export function plannedFor(value: unknown, method: string, account: string): Readonly<Record<string, unknown>> {
  const plan = planOf(value, method)
  const output = plan["output"] as Readonly<Record<string, unknown>>
  if (output["account"] !== account) {
    throw failure("ACCOUNT_MISMATCH", `the plan was made for the account "${String(output["account"])}", and this commit names "${account}"`, "Plan the change again from the account that should make it.")
  }
  return plan
}

/** The plan a stored value is, with its `output`, or a refusal naming the preview that should have answered it. */
export function planOf(value: unknown, method: string): Readonly<Record<string, unknown>> {
  const plan = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  const output = typeof plan["output"] === "object" && plan["output"] !== null && !Array.isArray(plan["output"]) ? (plan["output"] as Record<string, unknown>) : {}
  if (plan["method"] !== method) throw planRefusal(method)
  return { ...plan, output }
}

/** A string a plan holds, or a refusal when it is not one. */
export function planString(plan: Readonly<Record<string, unknown>>, key: string, method: string): string {
  const value = plan[key]
  if (typeof value !== "string" || value.trim() === "") throw planRefusal(method)
  return value
}

/** A string inside a plan's `output`, or a refusal when it is not one. */
export function outputString(plan: Readonly<Record<string, unknown>>, key: string, method: string): string {
  const output = typeof plan["output"] === "object" && plan["output"] !== null && !Array.isArray(plan["output"]) ? (plan["output"] as Record<string, unknown>) : {}
  const value = output[key]
  if (typeof value !== "string" || value.trim() === "") throw planRefusal(method)
  return value
}

/** True when `value` is a pattern-matching string, for an optional plan field. */
export function matches(value: unknown, pattern: RegExp): boolean {
  return typeof value === "string" && pattern.test(value)
}
