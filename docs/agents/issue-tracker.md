# Issue tracker: GitHub

需求、规格和任务记录在 `leiyihai/Pigma` 的 GitHub Issues，使用 `gh` 操作。

- 创建前用 `gh repo view --json nameWithOwner` 核对目标仓库；写入时显式传入 `-R leiyihai/Pigma`。
- 发布规格或任务：`gh issue create --title "…" --body-file <文件>`，按技能要求添加标签。发布内容使用简体中文。
- 读取任务：`gh issue view <编号> --json number,title,body,labels,comments`。
- 列出任务：`gh issue list`，按需使用 `--state` 和 `--label`。
- 评论用 `gh issue comment`，标签用 `gh issue edit --add-label` 或 `--remove-label`。关闭前说明原因，再执行 `gh issue close`。
- 子任务优先使用 GitHub 原生子 Issue（`gh issue create --parent <父编号>`），不可用时在正文注明父 Issue。
- 阻塞关系优先使用 GitHub 原生依赖（`gh issue create --blocked-by <编号>`），不可用时在正文列出阻塞 Issue。所有阻塞项关闭后才开始。

**PRs as a request surface: no.**
