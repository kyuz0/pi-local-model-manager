// Source-backed defaults, not advertised deployment capabilities:
// https://github.com/vllm-project/recipes/blob/main/models/deepseek-ai/DeepSeek-V4.1-Flash.yaml
// https://github.com/vllm-project/vllm/blob/main/vllm/tokenizers/deepseek_v41.py
export function vllmDeepseek41Flash(model) {
  return model.owned_by === 'vllm' && deepseek41Flash(model);
}

export function deepseek41Flash(model) {
  const name = (typeof model.name === 'string' && model.name.trim() ? model.name : model.id)
    .toLowerCase().replace(/\s+/g, '-');
  return /(?:^|[^a-z0-9])deepseek[._-]v?4[._-]1[._-]flash(?:[^a-z0-9]|$)/.test(name);
}
