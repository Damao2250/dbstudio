## 这个 PR 做了什么

<!-- 一句话说明。如果是修 bug，附上 Issue 编号 -->

Closes #

## 改动类型

- [ ] 修 bug
- [ ] 新功能
- [ ] 重构（不改变行为）
- [ ] 文档 / 注释
- [ ] 构建 / CI

## 自查清单

- [ ] `npm run check` 通过（tsc + eslint + vitest）
- [ ] `cargo fmt --check` 通过
- [ ] `cargo clippy --all-targets -- -D warnings` 通过
- [ ] `cargo test --lib` 通过
- [ ] `cargo test --tests` 通过（真实库不可达时自动跳过）
- [ ] 新增逻辑有对应测试（纯函数优先）
- [ ] 没有提交调试代码（`console.log` / `dbg!` / 临时文件）
- [ ] 涉及 UI 的改动，手动点过一遍真实路径
- [ ] 涉及前后端契约的改动，`ipc.contract.test.ts` 通过

## 截图 / 录屏

<!-- UI 改动请附上，方便 review -->
