# 桌面微景观与视觉展馆 · desk-diorama

放在桌边的微缩箱庭与视觉玩具合集。安静、克制、无分数与失败惩罚，纯前端静态构建。

- **在线预览（Cloudflare Pages）**：https://desk-diorama.pages.dev/
- **壁纸模式（Lively Wallpaper 直连 URL）**：`https://desk-diorama.pages.dev/?wallpaper=1#storm-glass`（可把 `#storm-glass` 换成任意场景 id）
- **仓库地址**：https://github.com/OsscarSon/desk-diorama

## 全部 19 个场景（含分支分组）

### 微景观小世界
- **箱庭与铁道**：`townscaper-mini`（点选式程序化建城）、`forest-train`（微缩森林蒸汽小火车）
- **街角与切面**：`voxel-street`（3D 体素微缩街景 · 骑楼橘猫 / 复古绵羊 / 热咖啡）、`cutaway-room`（切面微缩房间 · 爆炸拆解）
- **自然微景**：`terrarium-jar`（会随真实天数生长的生态玻璃瓶）、`meadow-ruins`（微缩石砌草地布景）

### 解压
- **精密机械与星仪**：`mechanical-exploded`（机械表机芯 · 爆破拆解 / 手动上链 / 同步时间）、`brass-orrery`（黄铜太阳系仪 · 星历时光机 / 爆破拆解 / 行星大聚会）
- **东方禅意水面与沙**：`zen-sand`（枯山水划沙盘 · 自由移石 / 落樱飞雪 / 延时录像）、`koi-pond`（锦鲤池 · 撒鱼食互动）
- **手感解压玩具**：`squishy-toy`（软弹捏捏乐 · 焦糖布丁/草莓大福/小猫肉垫/蜜桃果冻）、`hex-island`（六边形岛屿音乐盒 · 四声部光针扫频演奏）、`rainy-window`（雨夜车窗 · 擦雾写字）

### 视觉艺术
- **流体与磁液**：`fluid-canvas`（实时流体模拟 · 麦克风吹墨）、`ferrofluid`（黑曜/铋晶/水银磁流体）、`lava-lamp`（光线步进熔岩灯）
- **气象与天体物理**：`storm-glass`（桌面风暴玻璃瓶 · Open-Meteo 实时天气）、`flow-globe`（全球动态流场地球）、`pendulum-wave`（15 球物理钟摆波）

## 全站功能与快捷键
- `B`：收起 / 展开左侧分类分支侧边栏
- `H`：进入 / 退出 **壁纸隐身模式**（隐藏全部 UI，兼容 Windows Lively Wallpaper）
- `Esc`：关闭总览弹窗或退出壁纸模式
- 侧边栏底部：**实时天色**（全站光照跟系统时钟变化）、**夜间巡游**（每 25 秒自动切换场景）、**壁纸 H**
- 参数抽屉右上：**复制分享链接**（小镇 / 六边形岛 / 枯山水布局编码进 URL）、**导出复古明信片**（带邮票与邮戳日期）、**全屏切换**
- 彩蛋：**橘猫串门 & 小人物互动** —— 南洋茶室的小橘猫会悄悄溜去其他场景；**8 个微缩场景中新增 18 位可点击互动的小人物**（南洋咖啡叔、撑伞行人、书店读者、书房写作者、森林站长与旅人、草地画师与牧羊女孩、锦鲤池观鱼人、海边镇民、禅意观沙者与音乐盒小岛民）。
- 质感升级：**Rapier3D 真实桌面物理爆破**、**半分辨率选择性 Bloom 泛光**、**程序化多贴图 Sobel 法线 PBR 材质 + `RoomEnvironment` 棚拍反射**、**软糖次表面透光着色器**、**懒加载 Tone.js 混响琴音引擎**。

## 本地开发

```bash
npm install
npm run dev
npm run build
```

> Windows PowerShell 若限制脚本执行，请使用 `npm.cmd` / `npx.cmd`。

## 性能与许可
- 同一时间仅挂载 1 个活跃场景，切换时动态懒加载并释放全部 WebGL 与音频资源。
- 第三方依赖、API 与开源推荐见 [CREDITS.md](./CREDITS.md)。
