# Leida v0.10.52 R5

[下载 Windows 完整版、Chrome 助手和校验文件](https://github.com/ihzzy630-crypto/LatAmCollector/releases/tag/windows-v0.10.52-r5) · [直接下载升级补丁](./Leida-v0.10.52-to-R5-Patch.zip?raw=true)

Leida v0.10.52 R5 · Windows x64 便携版

## 首次使用
将完整便携包全部解压到可写目录，再运行 Leida\LatAmCollector.exe。Chrome 扩展管理页打开开发者模式，选择「加载已解压的扩展程序」，指向 Leida\chrome_extension。

## 从 v0.10.52、R2、R3 或 R4 升级
1. 退出 Leida，备份原程序和 data 目录。请保留原浏览器配置和站点数据。
2. 将 R5 补丁解压到 LatAmCollector.exe 所在目录，合并 _internal 和 chrome_extension 并覆盖同名文件。不要删除原目录或 data。
3. 启动 Leida，在 chrome://extensions 重新加载 Leida 助手，确认助手版本 0.10.50.5。刷新已打开的 Leida 和 Shopee 页面。

## R5 包含 R4 的改动
· 在「选品排柜模拟 → 选品验证」核对单包成本、同行店铺、历史与季节性。组合原报价与新试算分开，确认采纳后才更新组合。
· 多件装按可售份核算，综合成本已含货损和仓操。按日常和压力情景查看贡献及采购预算。
· 千单组合结合整箱库存、柜容和补货间隔推算可交付量。未填柜容时不限制体积，未填补货间隔时仅计首批。
· 选品雷达改进类目跳转、同款识别、销量趋势和历史价格说明。Chrome 助手改进子类补采、翻页识别和复查去重。

本目录提供基于 v0.10.52 的前端与助手增量文件。完整包沿用已发布的 v0.10.52 后端。请下载发行附件，直接从仓库根目录构建会得到旧版后端。
