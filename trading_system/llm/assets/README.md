# DeepSeek Flash token counting

Current `deepseek-flash` requests use the [1214 reference encoder](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214/tree/1589ebaad349c28fa53ee02584ff0b48c1728522/encoding).
The application preserves the template spans returned by `encode_messages` and
calls `tokenize_prompt` before dispatch. The 1214 tokenizer JSON and MIT license
match the 1017 copies byte for byte, so both releases share those files.
[1214 provenance](deepseek-v41-flash1214-provenance.json) records the pinned
source revision, paths and SHA-256 digests.

Replaying a verified [1017 source](deepseek-v41-flash1017-provenance.json)
uses the original prompt encoder and counting rules. Older HTTP JSON receipts
use the V4 tokenizer below. Neither historical counter can authorize a new send.

## Historical V4 tokenizer

- Source: <https://cdn.deepseek.com/api-docs/deepseek_v4_tokenizer.zip>
- Documentation: <https://api-docs.deepseek.com/zh-cn/quick_start/token_usage/>
- ZIP SHA-256: `e7310d1dafe0a86d8a5629fe78a7c763760f651db9b8682718a1781dcd6fe495`
- `deepseek-v4-tokenizer.json` SHA-256:
  `89085f12ef79460ac5f66d1119325ddfc694b4ab209d80bbd81d35f081dc9614`

The runtime verifies the JSON digest before loading it. If the file is missing
or changed, model budgeting fails closed rather than falling back to character
counts or a guessed window.
