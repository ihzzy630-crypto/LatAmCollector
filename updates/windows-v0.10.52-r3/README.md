# Leida v0.10.52 R3 · 选品验证与试单排柜

[下载 Windows 发行版](https://github.com/ihzzy630-crypto/LatAmCollector/releases/tag/windows-v0.10.52-r3) · [下载升级补丁](./Leida-v0.10.52-to-R3-Patch.zip?raw=true) · [核对 SHA-256](./SHA256SUMS.txt)

### 本次更新
- 在「选品排柜模拟 → 到货选品 → 选品验证」比较同类商品的价格带、店铺集中度和近期月销，筛选少评有量的新品。样本来自本机采集库。
- 填写采购单价、起订量与箱规后，对比海运和空运，按整箱计算试单预算和柜容。加入「千单组合」后可查看超容提醒并导出。
- 保留 R2 的月销复查提醒。主程序仍显示 v0.10.52，Chrome 助手沿用 v0.10.50。

### 选择下载包
- **已安装 v0.10.52 原版或 R2**，退出 Leida，备份 `_internal\static` 和 `data`。将 `Leida-v0.10.52-to-R3-Patch.zip` 解压到 `LatAmCollector.exe` 所在目录，合并 `_internal` 并覆盖同名文件。重启后按 Ctrl+F5 刷新。
- **首次使用或版本更早**，将 `Leida-v0.10.52-R3-Windows-x64-Portable.zip` 全部解压到新目录。迁移数据时先退出旧程序，备份原 `data`，把它的副本放到新主程序旁，再运行 `Leida\LatAmCollector.exe`。
- 完整包已含 Chrome 助手和离线翻译模型。可用 `SHA256SUMS.txt` 校验。GitHub 自动生成的 Source code 仅供开发查看。

### 开发说明
本目录的 `_internal/static` 保存相对 Windows v0.10.52 的完整前端增量，共六个文件。运行时依赖 v0.10.52 的后端和其他静态资源。仓库根目录是较早的源码，直接用它构建会缺少新版功能。

升级补丁的 SHA-256 为 `c6ca5c2e7ea46155931dc811adab2163d711d5726d2451a7aee3e260b75dee45`。
