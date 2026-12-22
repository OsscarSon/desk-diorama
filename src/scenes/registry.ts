import type { SceneCategory, SceneEntry } from '../types/scene';

export const DEFAULT_SCENE_ID = 'fluid-canvas';

export const SCENE_CATEGORIES: SceneCategory[] = [
  {
    id: 'micro-world',
    label: '微景观小世界',
    description: '可旋转、点按与细细观察的桌面箱庭',
  },
  {
    id: 'relax',
    label: '解压',
    description: '慢节奏、有手感、无胜负约束的桌面玩具',
  },
  {
    id: 'visual-art',
    label: '视觉艺术',
    description: '实时着色器与数学模拟驱动的动态画布',
  },
];

export const SCENES: SceneEntry[] = [
  // A: 微景观小世界
  {
    id: 'townscaper-mini',
    name: '点选式程序化建城',
    subtitle: 'Townscaper Mini',
    category: 'micro-world',
    status: 'ready',
    hasAudio: true,
    description:
      '水面上的小型 3D 网格底座，点一下生成石台或彩色小屋，自动拼接斜屋顶、支柱与尖塔，并本地自动存档。',
    interactionNote: '左键点击海面或屋顶生长建筑，右键拆除；屋顶冒出袅袅炊烟，刷新网页保留作品。',
    techNote: 'Three.js + 轻量邻接规则 + 自定义水波浪花着色器 + localStorage 自动存档。',
    controls: [
      {
        type: 'select',
        key: 'colorMode',
        label: '建筑色系',
        options: [
          {
            value: 'mediterranean',
            label: '地中海',
            swatches: ['#e07a5f', '#f2cc8f', '#81b29a'],
          },
          {
            value: 'coastal-white',
            label: '海边白屋',
            swatches: ['#f4f1ea', '#3a6ea5', '#b8c4c9'],
          },
          {
            value: 'autumn-brick',
            label: '暖砖秋色',
            swatches: ['#b5533c', '#d48c46', '#6b4f4f'],
          },
          {
            value: 'auto-cycle',
            label: '自动轮换',
            swatches: ['#e76f51', '#2a9d8f', '#e9c46a'],
          },
        ],
      },
      {
        type: 'select',
        key: 'toolMode',
        label: '点选工具',
        options: [
          { value: 'build', label: '搭建' },
          { value: 'demolish', label: '拆除' },
        ],
      },
      {
        type: 'select',
        key: 'timeOfDay',
        label: '天色光照',
        options: [
          { value: 'morning', label: '晨光' },
          { value: 'afternoon', label: '午后' },
          { value: 'dusk', label: '黄昏' },
        ],
      },
      {
        type: 'action',
        key: 'generateTown',
        label: '随机生成海岛小镇',
      },
    ],
    defaultValues: {
      colorMode: 'mediterranean',
      toolMode: 'build',
      timeOfDay: 'afternoon',
    },
    loader: () => import('./townscaper-mini'),
  },
  {
    id: 'voxel-street',
    name: '3D 体素微缩街景',
    subtitle: 'Voxel Street',
    category: 'micro-world',
    status: 'ready',
    hasAudio: true,
    description:
      '三层阶梯式南洋老店屋街角切面（南洋茶室 / 百草堂 / 旧书店 / 阁楼唱片屋），带有铁艺挂牌、骑楼橘猫与复古绵羊摩托。',
    interactionNote: '点击橘猫会伸懒腰喵叫，点击茶室圆桌热气腾腾，点击灯牌/灯笼触发摇晃与开关灯。',
    techNote: 'Three.js 程序化街角体素建筑 + 暖冷双光源 + 霓虹招牌纹理 + 柔和雨声。',
    controls: [
      {
        type: 'select',
        key: 'lighting',
        label: '昼夜光照',
        options: [
          { value: 'dusk', label: '傍晚' },
          { value: 'night', label: '夜雨' },
          { value: 'day', label: '晴昼' },
        ],
      },
      {
        type: 'toggle',
        key: 'rain',
        label: '热带落雨',
      },
      {
        type: 'toggle',
        key: 'autoRotate',
        label: '缓慢环绕',
      },
      {
        type: 'action',
        key: 'toggleLamps',
        label: '切换店铺灯火',
      },
    ],
    defaultValues: {
      lighting: 'dusk',
      rain: false,
      autoRotate: true,
    },
    loader: () => import('./voxel-street'),
  },
  {
    id: 'terrarium-jar',
    name: '桌面生态玻璃瓶',
    subtitle: 'Terrarium Jar',
    category: 'micro-world',
    status: 'ready',
    hasAudio: true,
    description:
      '透明钟形玻璃罩里的苔藓、鹅卵石、紫水晶簇与蕨类微景观，分层土壤清晰可见。',
    interactionNote: '点按喷水雾（内壁起雾与水珠下滑）或摆放石块，可切换晴 / 雨 / 雾与萤火傍晚。',
    techNote: 'Three.js 物理玻璃材质 + InstancedMesh 摇曳草叶 + 动态水珠与雾化层。',
    controls: [
      {
        type: 'select',
        key: 'weather',
        label: '微气候',
        options: [
          { value: 'sunny', label: '晴朗' },
          { value: 'rain', label: '细雨' },
          { value: 'mist', label: '薄雾' },
          { value: 'evening', label: '萤火夜' },
        ],
      },
      {
        type: 'select',
        key: 'interaction',
        label: '点按操作',
        options: [
          { value: 'spray', label: '喷水雾' },
          { value: 'place-stone', label: '摆石块' },
        ],
      },
      {
        type: 'slider',
        key: 'humidity',
        label: '瓶壁水雾',
        min: 0,
        max: 1,
        step: 0.05,
        precision: 2,
      },
      {
        type: 'action',
        key: 'sprayMist',
        label: '轻喷一次水雾',
      },
    ],
    defaultValues: {
      weather: 'sunny',
      interaction: 'spray',
      humidity: 0.35,
    },
    loader: () => import('./terrarium-jar'),
  },
  {
    id: 'cutaway-room',
    name: '切面微缩房间',
    subtitle: 'Cutaway Room',
    category: 'micro-world',
    status: 'ready',
    hasAudio: true,
    description:
      '漂浮在胡桃木底座上的低多边形书房与角落咖啡馆切面，暖光台灯、意式咖啡角与吊扇静静相伴。',
    interactionNote: '点击台灯/吊扇/窗户可直接开关交互，拖动爆炸分解滑块拉开屋顶、墙面与家具层。',
    techNote: 'Three.js 分层群组插值爆炸位移（预留 .glb 模型替换接口）+ 暖光氛围。',
    controls: [
      {
        type: 'slider',
        key: 'explode',
        label: '爆炸分解',
        min: 0,
        max: 1,
        step: 0.01,
        precision: 2,
      },
      {
        type: 'toggle',
        key: 'lampOn',
        label: '书桌台灯',
      },
      {
        type: 'toggle',
        key: 'fanOn',
        label: '木质吊扇',
      },
      {
        type: 'toggle',
        key: 'windowRain',
        label: '窗外细雨',
      },
    ],
    defaultValues: {
      explode: 0,
      lampOn: true,
      fanOn: true,
      windowRain: false,
    },
    loader: () => import('./cutaway-room'),
  },
  {
    id: 'meadow-ruins',
    name: '微缩石砌草地布景',
    subtitle: 'Meadow Ruins',
    category: 'micro-world',
    status: 'ready',
    hasAudio: true,
    description:
      '参考 Tiny Glade 气质的圆形苔藓草地底座，自带石拱遗迹、野花松桦与慢吞吞漫步的小羊。',
    interactionNote: '切到「砌墙」拖动自由画弧生成带拱门的苔藓石墙，「种植」点种野花与树，右键始终可环绕。',
    techNote: 'Three.js + simplex-noise 起伏草坡 + 样条石墙与自动拱门 + InstancedMesh 草叶。',
    controls: [
      {
        type: 'select',
        key: 'mode',
        label: '交互模式',
        options: [
          { value: 'orbit', label: '环绕观赏' },
          { value: 'draw-wall', label: '自由砌墙' },
          { value: 'plant', label: '点种花树' },
        ],
      },
      {
        type: 'select',
        key: 'lighting',
        label: '时段光影',
        options: [
          { value: 'morning', label: '晨雾' },
          { value: 'golden', label: '金晖' },
          { value: 'night', label: '星夜' },
        ],
      },
      {
        type: 'slider',
        key: 'wallHeight',
        label: '石墙高度',
        min: 0.6,
        max: 2.0,
        step: 0.1,
        precision: 1,
      },
      {
        type: 'action',
        key: 'addSheep',
        label: '再添一只小羊',
      },
    ],
    defaultValues: {
      mode: 'orbit',
      lighting: 'golden',
      wallHeight: 1.2,
    },
    loader: () => import('./meadow-ruins'),
  },
  {
    id: 'forest-train',
    name: '微缩森林蒸汽小火车',
    subtitle: 'Forest Train',
    category: 'micro-world',
    status: 'ready',
    hasAudio: true,
    description:
      '架在阿尔卑斯松林山谷上的桌面双环铁道：木质高架栈桥、苔藓石隧道、山谷小站与突突冒烟的复古蒸汽小火车。',
    interactionNote: '点击火车头拉响温润汽笛并喷出白烟；点击铁道道岔或切换按钮在内外环路线间平滑变轨。',
    techNote: 'Three.js CatmullRomCurve3 双闭环铁道 + simplex-noise 山谷 + 暖光车灯与 Web Audio 汽笛声。',
    controls: [
      {
        type: 'select',
        key: 'lighting',
        label: '时段光影',
        options: [
          { value: 'day', label: '晴昼' },
          { value: 'dusk', label: '黄昏' },
          { value: 'night', label: '星夜' },
        ],
      },
      {
        type: 'select',
        key: 'trackLoop',
        label: '铁道环线',
        options: [
          { value: 'outer', label: '外环栈桥' },
          { value: 'inner', label: '内环隧道' },
        ],
      },
      {
        type: 'slider',
        key: 'trainSpeed',
        label: '行车速度',
        min: 0,
        max: 2.2,
        step: 0.1,
        precision: 1,
      },
      {
        type: 'action',
        key: 'whistle',
        label: '鸣响蒸汽汽笛',
      },
    ],
    defaultValues: {
      lighting: 'dusk',
      trackLoop: 'outer',
      trainSpeed: 1.0,
    },
    loader: () => import('./forest-train'),
  },

  // B: 解压
  {
    id: 'zen-sand',
    name: '枯山水划沙盘',
    subtitle: 'Zen Sand',
    category: 'relax',
    status: 'ready',
    hasAudio: true,
    description:
      '浅木框沙盘，内有青石、雪见石灯笼与微缩盆景松；支持自由移石摆景、飘落樱瓣/飞雪与浅水涟漪池。',
    interactionNote: '「划沙」拖动耙出平行沙纹或水波，「移石」可自由拖拽石块与灯笼重新布局，右键环绕视角。',
    techNote: '16-bit 打包高度场 + 自定义法线与焦散着色器 + 飘落花瓣漂浮交互 + 摩擦白噪音。',
    controls: [
      {
        type: 'select',
        key: 'surfaceMode',
        label: '介质模式',
        options: [
          { value: 'sand', label: '枯山水细沙' },
          { value: 'water', label: '浅水涟漪池' },
        ],
      },
      {
        type: 'select',
        key: 'toolMode',
        label: '互动工具',
        options: [
          { value: 'rake', label: '划沙 / 搅水' },
          { value: 'move-stone', label: '自由移石' },
        ],
      },
      {
        type: 'select',
        key: 'rakeProngs',
        label: '沙耙齿数',
        options: [
          { value: '1', label: '1 齿' },
          { value: '3', label: '3 齿' },
          { value: '5', label: '5 齿' },
        ],
      },
      {
        type: 'select',
        key: 'season',
        label: '季节落瓣',
        options: [
          { value: 'sakura', label: '落樱' },
          { value: 'snow', label: '飞雪' },
          { value: 'none', label: '无' },
        ],
      },
      {
        type: 'slider',
        key: 'sunAngle',
        label: '阳光斜射角',
        min: 15,
        max: 70,
        step: 1,
        unit: '°',
        precision: 0,
      },
      {
        type: 'action',
        key: 'shakeReset',
        label: '轻晃托盘抚平',
      },
    ],
    defaultValues: {
      surfaceMode: 'sand',
      toolMode: 'rake',
      rakeProngs: '5',
      season: 'sakura',
      sunAngle: 28,
    },
    loader: () => import('./zen-sand'),
  },
  {
    id: 'hex-island',
    name: '六边形地块拼接',
    subtitle: 'Hex Island',
    category: 'relax',
    status: 'ready',
    hasAudio: true,
    description:
      '参考 Dorfromantik 气质的 37 格六边形浮空岛屿底座，松林、溪流、小屋与梯田随心拼接并自动存档。',
    interactionNote: '左键磁吸弹跳落位，相邻同类自动衔接；右键清空单格；刷新页面保留你的岛屿。',
    techNote: 'Three.js + 六边形轴向坐标 + 弹簧阻尼动画 + localStorage 自动存档。',
    controls: [
      {
        type: 'select',
        key: 'tileType',
        label: '地块类型',
        options: [
          { value: 'auto', label: '自动轮换' },
          { value: 'forest', label: '松林' },
          { value: 'stream', label: '溪流' },
          { value: 'cottage', label: '小屋' },
          { value: 'terrace', label: '梯田' },
        ],
      },
      {
        type: 'select',
        key: 'theme',
        label: '岛屿主题',
        options: [
          {
            value: 'autumn',
            label: '秋日暖枫',
            swatches: ['#d97706', '#b45309', '#f5e6cc'],
          },
          {
            value: 'coastal',
            label: '海边白屋',
            swatches: ['#f8fafc', '#2563eb', '#64748b'],
          },
          {
            value: 'tropical',
            label: '雨季热带',
            swatches: ['#059669', '#0d9488', '#8b5e34'],
          },
        ],
      },
      {
        type: 'action',
        key: 'fillRandom',
        label: '补满空余地块',
      },
    ],
    defaultValues: {
      tileType: 'auto',
      theme: 'autumn',
    },
    loader: () => import('./hex-island'),
  },
  {
    id: 'mechanical-exploded',
    name: '交互式机械结构拆解',
    subtitle: 'Mechanical Exploded',
    category: 'relax',
    status: 'ready',
    hasAudio: true,
    description:
      '参考 Bartosz Ciechanowski 极简科普风，呈现丝滑运转的精密机械表机芯，支持手动搓表冠上链与同步真实时间。',
    interactionNote: '上下拖动右侧黄铜表冠可上链并收紧发条；点击任意齿轮夹板查看原理说明。',
    techNote: 'Three.js ExtrudeGeometry 齿轮 + 顺滑/高振频双驱动模式 + 零 GC 蓝钢游丝动画。',
    controls: [
      {
        type: 'slider',
        key: 'explode',
        label: '分层拆解',
        min: 0,
        max: 1,
        step: 0.01,
        precision: 2,
      },
      {
        type: 'select',
        key: 'driveMode',
        label: '驱动质感',
        options: [
          { value: 'smooth', label: '顺滑扫秒' },
          { value: 'high-beat', label: '高振频 4Hz' },
        ],
      },
      {
        type: 'select',
        key: 'speed',
        label: '运转速度',
        options: [
          { value: '0', label: '暂停' },
          { value: '0.2', label: '慢动作' },
          { value: '1', label: '正常' },
          { value: '2.2', label: '加速' },
        ],
      },
      {
        type: 'toggle',
        key: 'realTime',
        label: '同步真实时间',
      },
      {
        type: 'toggle',
        key: 'cutawayBridge',
        label: '透视上夹板',
      },
    ],
    defaultValues: {
      explode: 0.15,
      driveMode: 'smooth',
      speed: '1',
      realTime: false,
      cutawayBridge: true,
    },
    loader: () => import('./mechanical-exploded'),
  },
  {
    id: 'brass-orrery',
    name: '黄铜太阳系仪',
    subtitle: 'Brass Orrery',
    category: 'relax',
    status: 'ready',
    hasAudio: true,
    description:
      '胡桃木底座上的古董黄铜轨道仪，刻度外环、齿轮臂与六大行星围绕日光运转，支持同步今日真实星历。',
    interactionNote: '拖动侧面小摇柄手摇加速；点击任意星体查看天文名片；点击按钮可转到今日行星位置。',
    techNote: 'Three.js PBR 黄铜与胡桃木 + J2000 简明行星黄经计算 + 玻璃风场双皮肤。',
    controls: [
      {
        type: 'slider',
        key: 'explode',
        label: '环层拆解',
        min: 0,
        max: 1,
        step: 0.01,
        precision: 2,
      },
      {
        type: 'select',
        key: 'skin',
        label: '星体材质',
        options: [
          { value: 'classic-brass', label: '古典黄铜' },
          { value: 'glass-wind', label: '玻璃风场' },
        ],
      },
      {
        type: 'slider',
        key: 'orbitSpeed',
        label: '公转速度',
        min: 0.2,
        max: 3.0,
        step: 0.1,
        precision: 1,
      },
      {
        type: 'toggle',
        key: 'autoDrive',
        label: '自动驱动',
      },
      {
        type: 'action',
        key: 'syncToday',
        label: '同步今日真实星历',
      },
    ],
    defaultValues: {
      explode: 0,
      autoDrive: true,
      skin: 'classic-brass',
      orbitSpeed: 1.0,
    },
    loader: () => import('./brass-orrery'),
  },

  // C: 视觉艺术
  {
    id: 'fluid-canvas',
    name: '实时流体模拟画布',
    subtitle: 'Fluid Canvas',
    category: 'visual-art',
    status: 'ready',
    hasAudio: false,
    description:
      '实时求解二维纳维-斯托克斯方程，呈现如墨水与烟雾般的扩散、漩涡与柔和融合。',
    interactionNote: '支持鼠标拖拽与移动端多点触控划动，可在右下角切换配色方案、调粘稠度或随机泼墨。',
    techNote: '原生 WebGL2/1 + GLSL 多 Pass 离屏帧缓冲（平流、散度、Jacobi 压力迭代、涡度限制）。',
    controls: [
      {
        type: 'select',
        key: 'palette',
        label: '配色方案',
        options: [
          {
            value: 'deep-sea',
            label: '深海蓝青',
            swatches: ['#0ea5e9', '#14b8a6', '#6366f1'],
          },
          {
            value: 'sunset-gold',
            label: '晚霞暖金',
            swatches: ['#f97316', '#f59e0b', '#e11d48'],
          },
          {
            value: 'neon-ink',
            label: '霓虹彩墨',
            swatches: ['#ec4899', '#8b5cf6', '#06b6d4'],
          },
          {
            value: 'sumi-ink',
            label: '水墨黑白',
            swatches: ['#1c1917', '#57534e', '#e7e0d2'],
          },
        ],
      },
      {
        type: 'slider',
        key: 'dissipation',
        label: '粘稠度 / 衰减',
        min: 0.15,
        max: 2.2,
        step: 0.05,
        precision: 2,
      },
      {
        type: 'slider',
        key: 'curl',
        label: '涡量强度',
        min: 0,
        max: 50,
        step: 1,
        precision: 0,
      },
      {
        type: 'slider',
        key: 'splatRadius',
        label: '笔刷半径',
        min: 0.1,
        max: 0.6,
        step: 0.02,
        precision: 2,
      },
      {
        type: 'action',
        key: 'randomSplat',
        label: '随机脉冲泼墨',
      },
    ],
    defaultValues: {
      palette: 'deep-sea',
      dissipation: 0.65,
      curl: 28,
      splatRadius: 0.26,
    },
    loader: () => import('./fluid-canvas'),
  },
  {
    id: 'flow-globe',
    name: '全球动态流场地球',
    subtitle: 'Flow Globe',
    category: 'visual-art',
    status: 'ready',
    hasAudio: false,
    description:
      '暗色球体表面呈现持续流动的风场、洋流与航线粒子线，参考 cambecc/earth 视觉气质。',
    interactionNote: '拖拽旋转缩放，切换全球信风 / 大圆航线 / 深海洋流预设，调节流速与粒子密度。',
    techNote: 'Three.js 球面流线粒子 + Fresnel 大气光晕（纯数学风场与航线，零外部付费 API）。',
    controls: [
      {
        type: 'select',
        key: 'preset',
        label: '流场预设',
        options: [
          { value: 'trade-winds', label: '全球信风' },
          { value: 'great-circles', label: '大圆航线' },
          { value: 'ocean-currents', label: '深海洋流' },
        ],
      },
      {
        type: 'slider',
        key: 'flowSpeed',
        label: '流动速度',
        min: 0.2,
        max: 2.5,
        step: 0.1,
        precision: 1,
      },
      {
        type: 'slider',
        key: 'density',
        label: '粒子密度',
        min: 0.3,
        max: 1.0,
        step: 0.05,
        precision: 2,
      },
      {
        type: 'toggle',
        key: 'autoSpin',
        label: '自转观赏',
      },
    ],
    defaultValues: {
      preset: 'trade-winds',
      flowSpeed: 1.0,
      density: 0.85,
      autoSpin: true,
    },
    loader: () => import('./flow-globe'),
  },
  {
    id: 'storm-glass',
    name: '桌面风暴玻璃瓶',
    subtitle: 'Storm Glass',
    category: 'visual-art',
    status: 'ready',
    hasAudio: true,
    description:
      '19 世纪航海家桌上的水滴形天气结晶瓶，950+ 枚樟脑晶体随气象与温度变化呈现沉晶、浮絮、羽晶与冰蕨。',
    interactionNote: '快速划过瓶身或点击「轻摇玻璃瓶」搅起旋涡晶雪，静置后缓缓重新结晶。',
    techNote: 'Three.js LatheGeometry 水滴玻璃 + InstancedMesh 结晶群 + 旋涡对流粒子。',
    controls: [
      {
        type: 'select',
        key: 'weather',
        label: '气象结晶',
        options: [
          { value: 'clear', label: '晴朗沉晶' },
          { value: 'cloudy', label: '多云浮絮' },
          { value: 'storm', label: '暴风羽晶' },
          { value: 'frost', label: '严寒冰蕨' },
        ],
      },
      {
        type: 'slider',
        key: 'temperature',
        label: '环境温度',
        min: -5,
        max: 30,
        step: 1,
        unit: '°C',
        precision: 0,
      },
      {
        type: 'select',
        key: 'backlight',
        label: '背光氛围',
        options: [
          { value: 'moonlight', label: '冷月银蓝' },
          { value: 'amber', label: '暖烛琥珀' },
          { value: 'aurora', label: '极光幽翠' },
        ],
      },
      {
        type: 'action',
        key: 'shakeBottle',
        label: '轻摇玻璃瓶',
      },
    ],
    defaultValues: {
      weather: 'storm',
      temperature: 8,
      backlight: 'moonlight',
    },
    loader: () => import('./storm-glass'),
  },
];

export function getSceneById(id: string): SceneEntry | undefined {
  return SCENES.find((scene) => scene.id === id);
}
