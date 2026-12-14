# `@prismux/plugin-composer-mascots`

Official model-aware pixel AI companion mascot pack for the Prismux Chat Composer roof slot (`schemaVersion: "2.1.0"`).

## Key Principles

- **Model-Family Driven by Default (12 Companions)**: Automatically follows the active Composer model (`Claude`, `Gemini`, `GPT`, `DeepSeek`, `GLM`, `Qwen`, `Grok`, `MiniMax`, `Kimi`, `Hunyuan`, `Muse`, `MiMo`), with seamless backward-compatible alias normalization for legacy agent/harness IDs (`claude-code` → `claude`, `antigravity`/`agy` → `gemini`, `codex`/`openai` → `gpt`, `dsh` → `deepseek`, `zcode` → `glm`, `qoder` → `qwen`, `grokbuild` → `grok`, `muse-code`/`llama` → `muse`).
- **Native 6-Frame Pixel Atlases + 17-Row Seasonal Animations**: Each companion bundles a 6×9 (`480×720`) base atlas and a lazy-loaded 6×17 (`480×1360`) native seasonal/festival pixel atlas (`walk` + 4 seasons + 12 Chinese & Western festivals) served via `GET /plugins/composer-mascots/atlas?harnessId=<id>&pack=base|seasonal`.
- **Right-Click Companion Picker (Secondary Override)**: Right-click the mascot to preview or pin any of the 12 bundled companions, with one-click `Auto · Follow Model` reset.
- **Peek-First Posture & 0-FPS Suspension**: Quietly peeks along the top border of the composer while idle/typing, pops up smoothly on active/seasonal states, and suspends to 0 FPS when sleeping, hidden, unfocused, occluded, or under `prefers-reduced-motion`.
- **Zero Token Overhead**: `modelVisible: false`, zero prompt injection, zero external network requests.

## Bundled Atlases (12/12 Ready)

| Canonical Model ID | Display Name | Base Atlas (`480×720`, 6×9, `80×80`/frame) | Seasonal Atlas (`480×1360`, 6×17, `80×80`/frame) |
| ------------------ | ------------ | ------------------------------------------ | ------------------------------------------------ |
| `claude`           | Claude       | `assets/atlases/claude.png`                | `assets/atlases/seasonal/claude.png`             |
| `gemini`           | Gemini       | `assets/atlases/gemini.png`                | `assets/atlases/seasonal/gemini.png`             |
| `gpt`              | GPT          | `assets/atlases/gpt.png`                   | `assets/atlases/seasonal/gpt.png`                |
| `deepseek`         | DeepSeek     | `assets/atlases/deepseek.png`              | `assets/atlases/seasonal/deepseek.png`           |
| `glm`              | GLM          | `assets/atlases/glm.png`                   | `assets/atlases/seasonal/glm.png`                |
| `qwen`             | Qwen         | `assets/atlases/qwen.png`                  | `assets/atlases/seasonal/qwen.png`               |
| `grok`             | Grok         | `assets/atlases/grok.png`                  | `assets/atlases/seasonal/grok.png`               |
| `minimax`          | MiniMax      | `assets/atlases/minimax.png`               | `assets/atlases/seasonal/minimax.png`            |
| `kimi`             | Kimi         | `assets/atlases/kimi.png`                  | `assets/atlases/seasonal/kimi.png`               |
| `hunyuan`          | Hunyuan      | `assets/atlases/hunyuan.png`               | `assets/atlases/seasonal/hunyuan.png`            |
| `muse`             | Muse         | `assets/atlases/muse.png`                  | `assets/atlases/seasonal/muse.png`               |
| `mimo`             | MiMo         | `assets/atlases/mimo.png`                  | `assets/atlases/seasonal/mimo.png`               |
