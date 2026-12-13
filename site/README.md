# Tiger 多市场静态导出与历史快照

本目录按原报告保留历史附件链接。[独立 PnL 页面](../pnl/README.md#public-trading-whitepaper)使用同一份 PDF。仓内附件与网站部署分开核验。

Tiger 的 `us-public-intelligence-paper-v2` 在新增的美股普通做多纸面计划中采用 `us-short-swing-v1`。A 股、港股、演示和其他历史流程沿用各自的规则。

## 构成总览

| 层 | 位置 | 说明 |
|---|---|---|
| 组合总览 | `site/index.html` | 根据各市场结果和可用的组合数据生成，缺少数据时保留提示 |
| 各市场日报 | `site/us.html`、`cn.html`、`hk.html` | 沿用各市场报告的内容和生成日期。历史文件保留当时的交易理念与白皮书版本 |
| 报告生成器 | `trading_system/report_html.py` | 将研究结果渲染为自包含报告，使用 `report_assets.py` 核验本地 PDF |
| 静态导出 | `scripts/build_site.py` | 将各市场日报按原字节分发到对应页面，连同页面声明的本地 PDF 一起校验和复制 |
| 美股短线交易白皮书 | [2026.12.12 版](AI短线美股交易白皮书_20261212.pdf) | 与报告附件、PnL 页面附件字节一致。[7 月原版](AI短线美股交易白皮书_20260730.pdf) 供旧报告查阅 |

## 数据流（后端 → 前端）

```
trading_system/ 研究结果
      │  PipelineResult（市场环境/板块/产业链/观察名单/决策/动作）
      ▼
report_html.render_html()  ── 生成 ──▶  reports/日报_YYYYMMDD.html
      │                                       │ 同步
      ▼                                       ▼
  scripts/build_site.py             site/us.html、cn.html、hk.html（首页为组合总览）
```

## 本地重新生成静态网站

```bash
python3 scripts/build_site.py --out /tmp/tiger-site-preview
```

普通日报仅在 HTML 输出目录内有通过检查的同名白皮书时生成下载。严格报告不自动附 PDF。导出器保留历史链接，缺失已声明附件会中止导出。

## 纪律

- **自包含**：`index.html` 不允许引用任何外部脚本/样式/图片（测试套件有断言守护）。
- **数据诚实**：演示数据必须在数据源栏明确标注"离线合成演示数据"；真实运行如实披露行情血缘与降级轨迹。
- **投资者脱敏**：网站只呈现业务语言结论，不暴露内部公式、权重与阈值。
