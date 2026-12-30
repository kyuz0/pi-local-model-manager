# Configuration

Settings live in `local-pi-models.json` inside Pi's agent directory:

```json
{
  "host": "localhost",
  "ports": "8000,8001",
  "maxTokens": 32768
}
```

`maxTokens` includes reasoning and answer tokens. Discovery caps it at the context limit and any output limit advertised by the server. Missing context metadata prevents a new model entry; unknown image support produces a text-only entry and a warning.

Refresh preserves unrelated providers, reports configuration conflicts and creates a private backup. Unreachable servers retain their last known entries. Closed ports and empty inventories remove extension-managed entries.

After changing ports, use `/local-models preview` to see which entries will be removed, then `/local-models refresh` to apply the change. Refresh and launcher startup remove unchanged managed entries for ports dropped from the same host. Ownership and the last generated settings are recorded in `models.json.local-lab-state.json`. Edited entries are kept. Select the new endpoint with `/model` if the old one was active.

## Radiance

Radiance discovery reads the model's advertised image support and accepted thinking
levels. It keeps the API model ID unchanged and preserves custom display names.
`/server_info` adds architecture and container quantization to discovery output
when its served model matches; this quantization label may not describe every
weight type in a mixed-precision file.

If Radiance reports an architecture name such as `qwen4exp`, start it with
`--served-model-name "Qwen3.8-Flash-Next IQ4R"` using the identity of the file you
actually loaded. Cockpit supplies this from its selected model. Discovery cannot
recover an exact model or quantization from a generic `/models/model.rad` path.

## Lemonade

Set `ports` to `13305` (or your Lemonade server's port), then refresh the catalogue.
Lemonade's `/v1/models` endpoint supplies model IDs, context limits and capability
labels. Vision-capable models accept images; models explicitly labelled for
transcription, embeddings, image generation or other non-chat tasks stay out of
the chat picker. Discovery respects the smallest advertised output limit.

For models labelled `reasoning`, **Off** sends `enable_thinking: false` and
**High** sends `enable_thinking: true`. Lemonade provides a Boolean toggle;
**High** enables thinking without requesting a particular effort level. Other
effort choices are hidden. Existing custom settings and exact overrides below
take precedence. A `disabled` override disables Pi's controls and leaves the
server's default unchanged; use **Off** to turn thinking off.

## Thinking controls

For OpenAI-compatible servers, list the literal values accepted by
`reasoning_effort` in each model's `reasoning_efforts` array in `/v1/models`.
For example, `["low", "high", "max"]` works even for an alias. Include `none`
or `off` only if it disables reasoning. A parameter name alone gives Pi no levels.

Pi also reads `capabilities.reasoning_efforts` when `supported_parameters`
includes `reasoning_effort`, or `/props.reasoning_efforts` for a single model
with no conflicting alias. Engine-specific controls such as template toggles
can use a different request format. Exact overrides take priority.

### vLLM DeepSeek V4.1 Flash

For vLLM endpoints serving DeepSeek V4.1 Flash, discovery enables image input
and **Off**, **Low**, **High**, **XHigh** and **Max** thinking controls. Off sends
`enable_thinking: false`; the other choices send `enable_thinking: true` and
`reasoning_effort` in `chat_template_kwargs`. Minimal and Medium are hidden.
See the [vLLM recipe](https://github.com/vllm-project/recipes/blob/main/models/deepseek-ai/DeepSeek-V4.1-Flash.yaml).

These are engine/model-family defaults when the model list omits capabilities;
discovery reports their assumed provenance. Advertised image metadata takes
precedence. The server must have vision enabled; a text-only deployment that
does not advertise this restriction cannot be distinguished automatically.
The served name must identify DeepSeek V4.1 Flash; aliases can use the
`vllm-deepseek41` thinking override. Custom thinking settings take precedence.

### Overrides

Thinking controls follow the detected engine and model family. For an alias or custom server, add an exact override:

```json
{
  "thinkingOverrides": [
    {"endpoint": "http://localhost:8000", "model": "my-model", "profile": "gufo-qwen"}
  ]
}
```

Profiles: `dwarfstar-qwen`, `gufo-qwen`, `gufo-qwen4`, `llama-qwen`, `llama-thinking-toggle`, `lemonade-thinking-toggle`, `dwarfstar-deepseek-v4`, `dwarfstar-deepseek41`, `gufo-deepseek-v4`, `gufo-deepseek41`, `gufo-inkling2`, `vllm-deepseek41`, `openai-effort`, `disabled`. An optional `thinkingLevelMap` supplies custom levels. Preview shows the selected profile; custom settings survive refresh.

For DeepSeek V4.1 Flash on Gufo, choose **Off**, **Low**, **High** or **Max**.
Pi sends [Gufo's `reasoning_effort` parameter](https://github.com/gufo-org/gufo/blob/c543aa5245a3a2a04f725e34dc98f5685c793cc0/docs/server.md#reasoning-controls).
The three enabled levels match [Gufo's distinct effort budgets](https://github.com/gufo-org/gufo/blob/c543aa5245a3a2a04f725e34dc98f5685c793cc0/src/models/deepseek41flash/chat_template.cpp#L30-L45).
For an existing model, run `/local-models refresh` and select it again with `/model`.

Gufo's Qwen4-35B-A3B supports **Off**, **Low**, **High** and **XHigh**.
Discovery selects these controls for that family on Gufo, including quantized
model names. Off sends `enable_thinking: false`; the other choices send the
corresponding `reasoning_effort` in `chat_template_kwargs`. These are engine and
model-family defaults; existing custom settings and exact overrides take precedence.
See [Gufo's Qwen4 controls](https://github.com/gufo-org/gufo/blob/816c2f8a698f787b4bbdb8d928add81c500f1dc9/docs/models/qwen4-35b-a3b.md#decoding-and-thinking).

Gufo's Inkling-2-Mini mapping sends `reasoning_effort`: `none` for Pi's **Off**,
then `minimal`, `low`, `medium`, `high`, `xhigh` and `max` for the corresponding
choices. Inkling treats `none` as effort zero and may still produce reasoning;
`xhigh` and `max` both select effort 0.99. See [Gufo's Inkling controls](https://gufo.blog/docs/development/models/inkling-2-mini#thinking)
and its [template implementation](https://github.com/gufo-org/gufo/blob/270f5250b688b33b4f601b062138b9a46818d279/src/models/inkling2/text/chat_template.cpp#L50).

## B-Line (Xenithium)

Discovery reads each model's `reasoning_efforts` from `/v1/models`, including
models served under aliases. Pi offers the advertised levels it supports and
sends the selected value as a top-level `reasoning_effort`. For example,
a server advertising `off`, `low`, `high` and `xhigh` exposes those four choices.
Run `/local-models refresh` and reselect the model to update an existing entry.

## Mistral 5 Nano and Flash (NemoChonk)

For [Gufo NemoChonk Nano 95B A7B](https://github.com/gufo-org/gufo/blob/c230d29ef5c0d73e2fc1e6ca9035e312eb7e7192/docs/models/nemochonk-nano.md#thinking),
Pi offers **Low**, **High** and **Max** when the server omits its effort list.
Gufo maps `none` to Low, so Pi hides Off.

For DwarfStar models advertising `reasoning_effort`, select **Off**, **Low**,
**High** or **Max**. The `-chat` alias keeps thinking disabled. B-Line
(Xenithium) requires reasoning and exposes the advertised subset of **Low**,
**High** and **Max**. Both engines default to High when no effort is specified.

Run `/local-models refresh` and reselect the model with `/model` to update an
existing generated entry. Explicit thinking overrides still take precedence.

## Launcher integration

Container launchers can set `host` to `local-model.internal` and supply the allowed ports. To initialize the catalogue before opening Pi:

```sh
PI_CODING_AGENT_DIR=/path/to/agent node scripts/initialize-models.mjs
```

The initializer reads the same settings. Exit code `3` means no usable model is available; the launcher can open the editor and offer a later refresh. `--preview` shows changes without writing them.

Launchers that provide a loopback proxy can set `gateway` to a URL such as
`http://127.0.0.1:19431/r/local-{port}` when using `local-model.internal`.
Discovery and the generated model connection use the corresponding proxy route.
Model identity and thinking overrides continue to use the original server endpoint.
The proxy supplies any required credentials.
