// Per-model labels: https://lemonade-server.ai/docs/api/openai/#model-labels
const nonChatModes = new Set([
  'transcription', 'embeddings', 'embedding', 'reranking', 'image', 'tts',
  'audio-generation', 'classification', 'classifier', '3d', 'video',
]);

export function lemonadeMetadata(model) {
  if (model.owned_by !== 'lemonade') return null;
  const labels = Array.isArray(model.labels) && model.labels.length &&
    model.labels.every(label => typeof label === 'string' && label.length) ? model.labels : null;
  return {
    image: labels ? labels.includes('vision') : null,
    reasoning: labels ? labels.includes('reasoning') : null,
    nonChatMode: labels && !labels.includes('chat') ? labels.find(label => nonChatModes.has(label)) : undefined,
  };
}
