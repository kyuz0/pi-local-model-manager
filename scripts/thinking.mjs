// Engine/template controls: docs/configuration.md#thinking-controls.
import { lemonadeMetadata } from './lemonade.mjs';
import { deepseek41Flash, vllmDeepseek41Flash } from './vllm.mjs';
const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const map = values => Object.fromEntries(levels.map(level => [level, values[level] ?? null]));
const effortCompat = { supportsReasoningEffort: true, thinkingFormat: 'openai' };
const templateCompat = {
  supportsReasoningEffort: false, thinkingFormat: 'chat-template',
  chatTemplateKwargs: {
    enable_thinking: { $var: 'thinking.enabled' },
    preserve_thinking: true,
    reasoning_effort: { $var: 'thinking.effort', omitWhenOff: true },
  },
};
const qwen = map({ off: 'none', low: 'low', medium: 'medium', xhigh: 'xhigh' });
const highMax = map({ off: 'none', high: 'high', max: 'max' });
const profile = (thinkingLevelMap, compat) => ({ reasoning: true, thinkingLevelMap, compat });

export const thinkingProfiles = Object.freeze({
  disabled: { reasoning: false },
  'dwarfstar-qwen': profile(map({ off: 'none', low: 'low', medium: 'medium', xhigh: 'high' }), templateCompat),
  'dwarfstar-deepseek-v4': profile(highMax, effortCompat),
  'dwarfstar-deepseek41': profile(map({ off: 'none', low: 'low', medium: 'medium', high: 'high', max: 'max' }), effortCompat),
  'gufo-qwen': profile(qwen, templateCompat),
  'gufo-qwen4': profile(map({ off: 'none', low: 'low', high: 'high', xhigh: 'xhigh' }), templateCompat),
  'gufo-deepseek-v4': profile(map({ off: 'none', low: 'low', high: 'high', max: 'max' }), templateCompat),
  // Gufo maps V4.1 Flash to three distinct enabled budgets (50, 75, 100).
  'gufo-deepseek41': profile(map({ off: 'none', low: 'low', high: 'high', max: 'max' }), effortCompat),
  'gufo-inkling2': profile(map({ off: 'none', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }), effortCompat),
  'llama-qwen': profile(qwen, templateCompat),
  'llama-thinking-toggle': profile(map({ off: 'none', high: 'high' }), {
    supportsReasoningEffort: false, thinkingFormat: 'chat-template',
    chatTemplateKwargs: { enable_thinking: { $var: 'thinking.enabled' } },
  }),
  'lemonade-thinking-toggle': profile(map({ off: 'none', high: 'high' }), {
    supportsReasoningEffort: false, thinkingFormat: 'qwen',
  }),
  'openai-effort': profile(map({ off: 'none', low: 'low', medium: 'medium', high: 'high', max: 'max' }), effortCompat),
  'vllm-deepseek41': profile(map({ off: 'none', low: 'low', high: 'high', xhigh: 'xhigh', max: 'max' }), {
    supportsReasoningEffort: false, thinkingFormat: 'chat-template',
    chatTemplateKwargs: {
      enable_thinking: { $var: 'thinking.enabled' },
      reasoning_effort: { $var: 'thinking.effort', omitWhenOff: true },
    },
  }),
});

export function validateThinkingOverrides(value = []) {
  if (!Array.isArray(value) || value.length > 256) throw new Error('thinkingOverrides must be an array of at most 256 entries');
  const seen = new Set();
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(key => !['endpoint', 'model', 'profile', 'thinkingLevelMap'].includes(key))) throw new Error('Invalid thinking override fields');
    const url = new URL(item.endpoint);
    if (url.protocol !== 'http:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || !((url.hostname === 'local-model.internal') || url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(url.hostname))) throw new Error('Thinking override endpoint must be a loopback HTTP origin or http://local-model.internal:<configured-port>');
    if (typeof item.model !== 'string' || !item.model.trim()) throw new Error('Thinking override needs an exact model ID');
    if (!Object.hasOwn(thinkingProfiles, item.profile)) throw new Error(`Unknown thinking profile: ${item.profile}`);
    const key = JSON.stringify([url.origin, item.model]);
    if (seen.has(key)) throw new Error('Duplicate endpoint/model thinking override');
    seen.add(key);
    if (item.thinkingLevelMap !== undefined) {
      const m = item.thinkingLevelMap;
      if (!m || typeof m !== 'object' || Array.isArray(m) || !Object.keys(m).length || Object.entries(m).some(([k, v]) => !levels.includes(k) || v !== null && (typeof v !== 'string' || !v.length || v.length > 128))) throw new Error('Invalid thinkingLevelMap: use Pi levels and string/null values');
      if (item.profile === 'disabled' || !Object.values(m).some(v => typeof v === 'string')) throw new Error('Thinking override must leave a supported level');
    }
    return { ...structuredClone(item), endpoint: url.origin };
  });
}

// A listed effort is a literal value for the top-level reasoning_effort field.
function effortList(efforts, path) {
  if (Array.isArray(efforts) && efforts.every(e => typeof e === 'string')) {
    const accepted = levels.filter(level => level !== 'off' && efforts.includes(level));
    if (accepted.length) {
      const off = efforts.includes('none') ? 'none' : efforts.includes('off') ? 'off' : null;
      return {
        support: true, profile: 'openai-effort',
        levelMap: map({ off, ...Object.fromEntries(accepted.map(level => [level, level])) }),
        evidence: path + '.reasoning_efforts', warning: null,
      };
    }
  }
  return { support: null, profile: null, evidence: path + ' has no usable reasoning efforts',
    warning: 'Server did not advertise usable reasoning levels. Set an exact endpoint/model override if needed.' };
}

export function discoverThinking(model, props, singleModel) {
  const lemonade = lemonadeMetadata(model);
  if (lemonade) return {
    support: lemonade.reasoning,
    profile: lemonade.reasoning === true ? 'lemonade-thinking-toggle' : lemonade.reasoning === false ? 'disabled' : null,
    evidence: lemonade.reasoning === null ? 'unknown; Lemonade supplied no valid capability labels' : '/v1/models.labels.reasoning (Lemonade)',
    warning: lemonade.reasoning === true
      ? 'Lemonade supports an on/off toggle: Off disables thinking; High enables it without selecting an effort level.'
      : lemonade.reasoning === false ? null : 'Lemonade supplied no valid reasoning labels. Set an exact endpoint/model override if needed.',
  };
  if (model.owned_by === 'radiance') {
    const caps = model.capabilities;
    if (caps?.reasoning === false) return {
      support: false, profile: 'disabled', evidence: '/v1/models.capabilities.reasoning', warning: null,
    };
    const efforts = caps?.reasoning_efforts;
    if (caps?.reasoning === true && Array.isArray(efforts) && efforts.every(e => typeof e === 'string')) {
      // Radiance's "minimal" disables thinking; do not present it as a reasoning level.
      const accepted = Object.fromEntries(['low', 'medium', 'high', 'xhigh', 'max']
        .filter(level => efforts.includes(level)).map(level => [level, level]));
      if (Object.keys(accepted).length) return {
        support: true, profile: 'openai-effort',
        levelMap: map({ ...(efforts.includes('none') ? { off: 'none' } : {}), ...accepted }),
        evidence: '/v1/models.capabilities.reasoning_efforts (template-probed accepted values)', warning: null,
      };
    }
    return { support: caps?.reasoning === true ? true : null, profile: null,
      evidence: '/v1/models.capabilities; accepted thinking levels unknown',
      warning: 'Radiance did not advertise accepted thinking levels; set an exact endpoint/model override if needed.' };
  }
  const advertised = Array.isArray(model.supported_parameters) && model.supported_parameters.includes('reasoning_effort');
  if (vllmDeepseek41Flash(model)) return {
    support: true, profile: 'vllm-deepseek41',
    evidence: 'vllm endpoint metadata + DeepSeek V4.1 Flash family default; deployed build/template unverified',
    warning: 'Using a vLLM/DeepSeek V4.1 Flash thinking default; deployed build/template is unverified. Existing custom settings or an exact endpoint/model override take precedence.',
  };
  const caps = singleModel ? props?.chat_template_caps : undefined;
  const engine = model.owned_by === 'ds4.c' ? 'dwarfstar' : model.owned_by === 'gufo' ? 'gufo' :
    model.owned_by === 'llamacpp' || model.owned_by === 'llama.cpp' || singleModel && typeof props?.chat_template === 'string' ? 'llama' : null;
  // This is a user-requested family default, not a discovered capability. A
  // served display name (DwarfStar's loaded GGUF name) takes priority over aliases.
  const name = (typeof model.name === 'string' && model.name || model.id).toLowerCase().replace(/\s+/g, '-');
  const nemoChonk = /(?:^|[^a-z0-9])(?:mistral[._-]?5|nemochonk)[._-](?:flash|nano)(?:[^a-z0-9]|$)/i;
  const isNemo = nemoChonk.test(name) || nemoChonk.test(model.id);
  // The DwarfStar chat alias disables thinking before applying the effort.
  if (isNemo && engine === 'dwarfstar' && model.id.endsWith('-chat')) return {
    support: false, profile: 'disabled', evidence: 'DwarfStar Mistral 5 chat alias', warning: null,
  };
  if (model.capabilities?.reasoning === false) return {
    support: false, profile: 'disabled', evidence: '/v1/models.capabilities.reasoning', warning: null,
  };
  const server = singleModel && (props?.model_alias == null || props.model_alias === model.id) ? props : null;
  if (model.reasoning_efforts !== undefined) return effortList(model.reasoning_efforts, '/v1/models');
  if (advertised && model.capabilities?.reasoning_efforts !== undefined) {
    return effortList(model.capabilities.reasoning_efforts, '/v1/models.capabilities');
  }
  if (server?.reasoning_efforts !== undefined) return effortList(server.reasoning_efforts, '/props');
  if (model.owned_by === 'xenithium') return effortList(undefined, '/v1/models');
  // Gufo Nano aliases "none" to Low, so there is no Off control.
  if (engine === 'gufo' && /(?:^|[^a-z0-9])nemochonk[._-]nano[._-]95b[._-]a7b(?:[^a-z0-9]|$)/.test(name)) return {
    support: null, profile: 'openai-effort', levelMap: map({ low: 'low', high: 'high', max: 'max' }),
    evidence: 'Gufo NemoChonk Nano family default; deployed build unverified',
    warning: 'Using Gufo NemoChonk Nano defaults. The server did not advertise reasoning levels.',
  };
  if (isNemo && engine === 'dwarfstar' && advertised) {
    return {
      support: true, profile: 'openai-effort', levelMap: map({ off: 'none', low: 'low', high: 'high', max: 'max' }),
      evidence: 'DwarfStar reasoning_effort + Mistral 5 family default; deployed build unverified',
      warning: 'Using DwarfStar Mistral 5 thinking defaults. The deployed build is unverified.',
    };
  }
  const qwen38 = /qwen[._-]?3[._-]8(?:[^0-9]|$)/.test(name);
  const qwen4 = /(?:^|[^a-z0-9])qwen[._-]?4[._-]35b[._-]a3b(?:[^a-z0-9]|$)/.test(name);
  const deepseek41 = /deepseek[._-]?v?4[._-]1(?:[^0-9]|$)/.test(name);
  const deepseek4 = !deepseek41 && /deepseek[._-]?v?4(?:[^0-9]|$)/.test(name);
  const inkling2 = /(?:^|[^a-z0-9])inkling[._-]?2[._-]?mini(?:[^a-z0-9]|$)/.test(name);
  let selected = null;
  if (qwen38 && engine) selected = `${engine}-qwen`;
  else if (engine === 'gufo' && qwen4) selected = 'gufo-qwen4';
  else if (engine === 'dwarfstar' && advertised && deepseek41) selected = 'dwarfstar-deepseek41';
  else if (engine === 'dwarfstar' && advertised && deepseek4) selected = 'dwarfstar-deepseek-v4';
  else if (engine === 'gufo' && deepseek41Flash(model)) selected = 'gufo-deepseek41';
  else if (engine === 'gufo' && deepseek4) selected = 'gufo-deepseek-v4';
  else if (engine === 'gufo' && inkling2) selected = 'gufo-inkling2';
  else if (engine === 'llama' && /qwen[._-]?3[-_]\d+(?:\.\d+)?b(?:[^a-z0-9]|$)/.test(name) && !/instruct|thinking|coder|2507/.test(name)) selected = 'llama-thinking-toggle';
  if (selected) return {
    support: advertised ? true : null,
    profile: selected,
    evidence: `${engine} endpoint metadata + family default from served name; source-backed controls, deployed build/template unverified`,
    warning: 'Using an engine/model-family thinking default; deployed build/template is unverified. Existing custom settings or an exact endpoint/model override take precedence.',
  };
  return {
    support: advertised || caps?.supports_reasoning_effort === true ? true : null,
    profile: null,
    evidence: advertised ? '/v1/models.supported_parameters.reasoning_effort; accepted values unknown' : caps?.supports_reasoning_effort === true ? '/props.chat_template_caps.supports_reasoning_effort; accepted values unknown' : 'unknown; no verified thinking controls',
    warning: 'Thinking controls/accepted levels are unknown; no family default applied. Set an exact endpoint/model thinking override if needed.',
  };
}

export function thinkingConfig(name, customMap, contextWindow) {
  if (!Object.hasOwn(thinkingProfiles, name)) throw new Error(`Unknown thinking profile: ${name}`);
  const result = structuredClone(thinkingProfiles[name]);
  // DwarfStar V4 falls back to high below its Think Max context threshold.
  if (name === 'dwarfstar-deepseek-v4' && contextWindow < 393216) result.thinkingLevelMap.max = null;
  if (customMap) result.thinkingLevelMap = map(customMap);
  return result;
}

const thinkingCompatKeys = ['thinkingFormat', 'supportsReasoningEffort', 'chatTemplateKwargs', 'chatTemplateArgs', 'thinkingTokenBudgetField', 'supportsThinkingTokenBudget'];
export function hasExplicitThinking(model, provider) {
  return model && (model.reasoning !== undefined || model.thinkingLevelMap !== undefined || thinkingCompatKeys.some(k => model.compat?.[k] !== undefined)) ||
    thinkingCompatKeys.filter(k => k !== 'supportsReasoningEffort').some(k => provider?.compat?.[k] !== undefined) || provider?.compat?.supportsReasoningEffort === true;
}

export function applyThinking(model, settings) {
  if (!settings.reasoning) {
    const next = { ...model, reasoning: false };
    delete next.thinkingLevelMap;
    if (next.compat) {
      next.compat = { ...next.compat };
      for (const key of thinkingCompatKeys) delete next.compat[key];
    }
    return next;
  }
  // Model-level controls override inherited provider defaults without changing
  // the endpoint's other models or unrelated compatibility/customization.
  const compat = { ...model.compat };
  for (const key of thinkingCompatKeys) delete compat[key];
  return { ...model, ...settings, compat: { ...compat, ...settings.compat } };
}
