# workflows

这里存放随仓库提供的 ComfyUI API 格式示例工作流。

## moss-real-api.json

- 用于验证 Mingle AI 的 ComfyUI 工作流导入、节点映射、LoRA 与高级参数。
- 正向提示词节点（节点 8）中的文本是**中性占位示例**。Mingle AI 在生成时会用当前请求的提示词覆盖它（见 `main.cjs` 的 `applyWorkflowMapping`），因此不影响实际使用。
- 工作流中的模型与 LoRA 文件名（如 `Moss\...safetensors`）用于匹配本机 ComfyUI 模型目录；换机器时需要按实际文件名调整节点映射或重命名本地模型。

## 本地敏感变体

如果需要在工作流里保存完整的成人向提示词或其他个人配置，请另存为：

- `workflows/*.local.json`
- `workflows/*.private.json`

这两种文件已被 `.gitignore` 排除，不会进入 Git 仓库。原完整提示词可从本地的 `moss-real-api.local.json` 查看（该文件只保留在本地）。

> GitHub 的《Sexually Obscene Content》政策禁止色情内容及包括文字在内的露骨性行为描写，私人仓库同样受 GitHub 条款约束。请勿把完整成人提示词、成人图片或相关截图提交到仓库；需要时保留在本地忽略文件中。
