# Leida v0.10.47

巴西 Shopee 选品与本地数据管理。商品、销量快照、评论、收藏和备注存放在安装目录的 `data` 文件夹。升级不会删除旧平台历史数据；界面与采集只使用 Shopee。

## 主要页面

- 经营概览：Shopee 商品数、销量口径、品类与最近变化。
- 选品雷达：价格、月销、累计销量、评分、上架时间、品类筛选；商品可收藏、备注和查看逐次销量及价格记录。
- 利润核算：现有表在 TK 栏。Shopee 与美客多栏等待完整模板。
- 批量采集：从已打开的 Shopee 分类或搜索列表加入队列；支持热门、最新上架和热销排序，暂停、续采与重采。
- 评论洞察：只列出收藏商品，按列表查看店铺、售价、月销量和本地评论数，点击商品名进入评论。可本机翻译和筛选。
- 数据管理：Shopee JSON 导入、商品与评论 CSV/Excel 导出、运行日志。

## Windows 升级

在原安装目录更新主程序和 `chrome_extension`，保留整个 `data` 文件夹。先关闭运行中的 Leida，更新后重新打开，在 `chrome://extensions` 重新加载 Leida 助手，再刷新已打开的 Shopee 页面。主程序与助手版本都应显示 0.10.47。

新电脑可从源码运行 `run_windows.bat`，或运行 `build_windows.bat` 构建 `dist/LatAmCollector.exe`。完整安装器需要 Inno Setup 6，运行 `windows/build-setup.ps1`。构建依赖见 `requirements.txt`。

Chrome 首次安装：打开 `chrome://extensions`，开启开发者模式，加载安装目录里的 `chrome_extension` 文件夹。保持 Leida 服务运行（默认 `http://127.0.0.1:8765`）。

本机翻译使用 Argos Translate 的离线语言包。翻译内容和原文保存在本机。
