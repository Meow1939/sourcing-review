# 贡献指南

欢迎提议规则、补充测试、改进界面或 Agent 接口。提交的代码和文档沿用 [MIT 许可](LICENSE)。功能应能在本地使用，不引入账号、付费开关或默认遥测。

## 准备与运行

需要 Node.js 22 或以上。直接打开 `index.html` 调试。核心模块没有第三方运行依赖。可选 Excel 依赖见 [Excel 操作](docs/excel.md)。

```sh
npm test
npm run build
python -B tests/excel_bridge_test.py
```

测试用例使用合成数据。不要提交平台导出表、真实采购报价、客户资料、Cookie、访问令牌或带有账号信息的截图。发起问题时，请给出版本、复现步骤、最小合成输入、预期和实际结果。

## 修改路径

| 修改内容 | 从这里开始 |
| --- | --- |
| 计费、比率和判定优先级 | `core.js`，添加边界与缺失值测试 |
| 校验、批量处理和样例 | `review.js`，同步 [字段说明](docs/data-contract.md) |
| CLI 与 MCP | `bin/`，验证 JSON、错误通道与退出码 |
| 桌面工作台 | `index.html`、`style.css`、`demo.js`，验证深浅外观和键盘操作 |
| Excel 导入导出 | `tools/excel_bridge.py`，复用核心计算，验证分表与防覆盖 |
| Skill | `skills/sourcing-review/SKILL.md`，保持指令与实际命令一致 |

修改样例、字段定义或 Skill 后运行 `npm run generate`，提交生成的示例、Schema 和两份客户端 Skill。不要手工改生成文件。发布用的单文件应用在 `dist/`，无需提交。

## 合并前自查

- [ ] 在 [任务清单](docs/roadmap.md) 或问题描述中说明要解决的具体场景。
- [ ] 新增规则有门槛两侧、正好等于和缺失输入的测试。多个入口使用同一套判断。
- [ ] 兼容现有输入，或写清版本迁移。所有新增默认值可解释，未知价格与费用留空。
- [ ] 运行受影响的测试，在 PR 中说明核验结果和未覆盖的行为。
- [ ] 查看暂存区，确认只包含公开代码、文档和合成样例。
