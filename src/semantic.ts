// A subset of LaunchDarkly's "semantic patch" instructions, applied to one environment's
// targeting. Used by the REST API and by scheduled changes. Variations are referenced by
// index (`variation: 0`), since LaunchLightly variations have no separate ids.

import type { FlagEnvConfig, Rule, Serve } from './compile';
import { ValidationError } from './compile';

export interface Instruction { kind: string; [k: string]: any }

export const ENV_INSTRUCTIONS = [
  'turnFlagOn', 'turnFlagOff', 'addTargets', 'removeTargets', 'replaceTargets', 'addRule', 'removeRule', 'replaceRules',
  'updateRuleVariationOrRollout', 'updateRuleDescription', 'reorderRules', 'updateFallthroughVariationOrRollout',
  'updateOffVariation', 'addPrerequisite', 'removePrerequisite', 'updatePrerequisite', 'replacePrerequisites',
] as const;
export const FLAG_INSTRUCTIONS = ['updateName', 'updateDescription', 'addTags', 'removeTags', 'markTemporary', 'markPermanent', 'archiveFlag', 'restoreFlag'] as const;

// A variation is named by index, or by the id the REST API reports (`<flag id>-v<index>`).
// `flagId` is left out for prerequisites, which refer to another flag's variations.
function variationIndex(ref: unknown, flagId?: string): number {
  if (typeof ref === 'number') return ref;
  const s = String(ref);
  if (/^\d+$/.test(s)) return Number(s);
  const m = /^(.+)-v(\d+)$/.exec(s);
  if (!m || (flagId && m[1] !== flagId)) throw new ValidationError(`Unknown variationId: ${s}`);
  return Number(m[2]);
}

function serveFrom(i: Instruction, flagId?: string): Serve {
  if (i.rolloutWeights) {
    const variations = Object.entries(i.rolloutWeights as Record<string, number>).map(([v, weight]) => ({ variation: variationIndex(v, flagId), weight: Number(weight) }));
    return { rollout: { variations, bucketBy: i.rolloutBucketBy ?? 'key', ...(i.rolloutContextKind ? { contextKind: i.rolloutContextKind } : {}) } };
  }
  const ref = i.variation ?? i.variationId;
  const v = ref === undefined || ref === null ? undefined : variationIndex(ref, flagId);
  if (v === undefined || Number.isNaN(v)) throw new ValidationError(`${i.kind}: give variationId, variation (an index) or rolloutWeights`);
  return { variation: v };
}

function ruleIndex(cfg: FlagEnvConfig, i: Instruction): number {
  const idx = cfg.rules.findIndex((r) => r.id === i.ruleId);
  if (idx < 0) throw new ValidationError(`${i.kind}: no rule with id ${i.ruleId}`);
  return idx;
}

export function applyEnvInstructions(input: FlagEnvConfig, instructions: Instruction[], flagId?: string): FlagEnvConfig {
  const cfg: FlagEnvConfig = structuredClone(input);
  for (const i of instructions) {
    switch (i.kind) {
      case 'turnFlagOn': cfg.on = true; break;
      case 'turnFlagOff': cfg.on = false; break;
      case 'addTargets':
      case 'removeTargets': {
        const kind = i.contextKind ?? 'user';
        const v = serveFrom(i, flagId).variation!;
        const values: string[] = (i.values ?? []).map(String);
        let t = cfg.targets.find((x) => x.contextKind === kind && x.variation === v);
        if (i.kind === 'addTargets') {
          if (!t) { t = { contextKind: kind, variation: v, values: [] }; cfg.targets.push(t); }
          for (const val of values) if (!t.values.includes(val)) t.values.push(val);
        } else if (t) {
          t.values = t.values.filter((x) => !values.includes(x));
          if (!t.values.length) cfg.targets = cfg.targets.filter((x) => x !== t);
        }
        break;
      }
      case 'replaceTargets': cfg.targets = (i.targets ?? []).map((t: any) => ({ contextKind: t.contextKind ?? 'user', variation: variationIndex(t.variation ?? t.variationId, flagId), values: t.values ?? [] })); break;
      case 'addRule': {
        const rule: Rule = { id: i.ruleId ?? crypto.randomUUID(), description: i.description, clauses: i.clauses ?? [], ...serveFrom(i, flagId), trackEvents: !!i.trackEvents };
        const before = i.beforeRuleId ? cfg.rules.findIndex((r) => r.id === i.beforeRuleId) : -1;
        if (before >= 0) cfg.rules.splice(before, 0, rule); else cfg.rules.push(rule);
        break;
      }
      case 'removeRule': cfg.rules.splice(ruleIndex(cfg, i), 1); break;
      case 'replaceRules': cfg.rules = (i.rules ?? []).map((r: any) => ({ id: r.id ?? r._id ?? crypto.randomUUID(), description: r.description, clauses: r.clauses ?? [], ...serveFrom(r, flagId), trackEvents: !!r.trackEvents })); break;
      case 'updateRuleVariationOrRollout': {
        const idx = ruleIndex(cfg, i);
        const { variation, rollout, ...rest } = cfg.rules[idx];
        cfg.rules[idx] = { ...rest, ...serveFrom(i, flagId) };
        break;
      }
      case 'updateRuleDescription': cfg.rules[ruleIndex(cfg, i)].description = i.description ?? ''; break;
      case 'reorderRules': {
        const ids: string[] = i.ruleIds ?? [];
        if (ids.length !== cfg.rules.length || ids.some((id) => !cfg.rules.find((r) => r.id === id))) throw new ValidationError('reorderRules: list every rule id once');
        cfg.rules = ids.map((id) => cfg.rules.find((r) => r.id === id)!);
        break;
      }
      case 'updateFallthroughVariationOrRollout': cfg.fallthrough = serveFrom(i, flagId); break;
      case 'updateOffVariation': cfg.offVariation = (i.variation ?? i.variationId) === undefined || (i.variation ?? i.variationId) === null ? null : variationIndex(i.variation ?? i.variationId, flagId); break;
      case 'addPrerequisite': cfg.prerequisites = [...cfg.prerequisites.filter((p) => p.key !== i.key), { key: i.key, variation: serveFrom(i).variation! }]; break;
      case 'updatePrerequisite': cfg.prerequisites = cfg.prerequisites.map((p) => (p.key === i.key ? { key: i.key, variation: serveFrom(i).variation! } : p)); break;
      case 'removePrerequisite': cfg.prerequisites = cfg.prerequisites.filter((p) => p.key !== i.key); break;
      case 'replacePrerequisites': cfg.prerequisites = (i.prerequisites ?? []).map((p: any) => ({ key: p.key, variation: variationIndex(p.variation ?? p.variationId) })); break;
      default: throw new ValidationError(`Unsupported instruction: ${i.kind}`);
    }
  }
  return cfg;
}

// ---- JSON Patch (RFC 6902) on a plain document ----

export interface PatchOp { op: 'add' | 'remove' | 'replace' | 'move' | 'copy' | 'test'; path: string; from?: string; value?: unknown }

function parsePointer(p: string): string[] {
  if (p === '') return [];
  if (!p.startsWith('/')) throw new ValidationError(`Bad JSON pointer: ${p}`);
  return p.slice(1).split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}

function walk(doc: any, parts: string[]): [any, string] {
  let cur = doc;
  for (const k of parts.slice(0, -1)) {
    if (cur === null || typeof cur !== 'object' || !(k in cur)) throw new ValidationError(`Path not found: /${parts.join('/')}`);
    cur = cur[k];
  }
  return [cur, parts[parts.length - 1]];
}

function get(doc: any, path: string): unknown {
  let cur = doc;
  for (const k of parsePointer(path)) {
    if (cur === null || typeof cur !== 'object' || !(k in cur)) throw new ValidationError(`Path not found: ${path}`);
    cur = cur[k];
  }
  return cur;
}

export function applyJsonPatch<T>(input: T, ops: PatchOp[]): T {
  const doc: any = structuredClone(input);
  for (const op of ops) {
    const parts = parsePointer(op.path);
    if (!parts.length) throw new ValidationError('Patching the whole document is not supported');
    const set = (value: unknown, insert: boolean) => {
      const [parent, key] = walk(doc, parts);
      if (Array.isArray(parent)) {
        const idx = key === '-' ? parent.length : Number(key);
        if (!Number.isInteger(idx) || idx < 0 || idx > parent.length) throw new ValidationError(`Bad array index in ${op.path}`);
        if (insert) parent.splice(idx, 0, value); else parent[idx] = value;
      } else parent[key] = value;
    };
    const remove = (path: string[]) => {
      const [parent, key] = walk(doc, path);
      if (Array.isArray(parent)) parent.splice(Number(key), 1);
      else { if (!(key in parent)) throw new ValidationError(`Path not found: ${op.path}`); delete parent[key]; }
    };
    switch (op.op) {
      case 'add': set(structuredClone(op.value), true); break;
      case 'replace': {
        // Lenient like LaunchDarkly's API: replacing a missing object member adds it.
        const [parent] = walk(doc, parts);
        if (Array.isArray(parent) || parent === null || typeof parent !== 'object') get(doc, op.path);
        set(structuredClone(op.value), false);
        break;
      }
      case 'remove': remove(parts); break;
      case 'copy': set(structuredClone(get(doc, op.from!)), true); break;
      case 'move': { const v = get(doc, op.from!); remove(parsePointer(op.from!)); set(v, true); break; }
      case 'test': if (JSON.stringify(get(doc, op.path)) !== JSON.stringify(op.value)) throw new ValidationError(`Test failed at ${op.path}`); break;
      default: throw new ValidationError(`Unknown JSON Patch op: ${(op as any).op}`);
    }
  }
  return doc;
}
