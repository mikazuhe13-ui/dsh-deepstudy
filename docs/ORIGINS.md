# 项目来源与改造范围

本仓库由 [mikazuhe13-ui](https://github.com/mikazuhe13-ui) 维护，在 [Cattofu](https://github.com/Miaotofu01) 的 [DeepStudy / Study-Mate](https://github.com/Miaotofu01/Study-Mate)（MIT）基础上开发。学习内核、早期 DSH 预设、阅读端和教学技能沿用了原项目的代码与文档。下列内容说明本仓库维护的功能，不表示对原有代码的版权发生转移。

## 本仓库的开发与维护

学习看板、侧栏学习区、课节笔记编辑器、学习教练和品牌界面在本仓库中开发或扩展。本版课节诊断复用既有作答记录和 L0–L5 等级，新增了以下规则和实现：

- [诊断规则](../lib/core/lesson-checkpoint.ts)按知识点最近一次有效作答计算独立覆盖，把覆盖与历史能力等级分开判断。[学习记录聚合与选题](../lib/loop/store.ts)让诊断卡和本节自测使用同一套规则，无需迁移学习记录。
- [课程阅读页](../lib/loop/client/courses.js)显示覆盖、等级、复述自评和建议。[自测界面](../lib/loop/client/review.js)沿用练习流程，限定当前学习区、科目和课节，返回后刷新诊断。
- [会话摘要](../lib/ask/lesson-checkpoint.ts)在课节匹配时提供受限的只读统计。[课节诊断技能](../preset/skills/lesson-checkpoint/SKILL.md)说明如何解读建议；学习、答疑和教练预设各自保留原有权限边界。

本项目自身的授权条款见[根目录 LICENSE](../LICENSE)；第三方组件的版权与许可文本单独收录在[构建产物通知](../dist/client-notices.txt)。KaTeX 的代码/字体许可分别见 `lib/katex/LICENSE` 与 `lib/katex/fonts/LICENSE`。
