import {
  getFluidPalette,
  samplePaletteColor,
  type FluidPalette,
  type RGB,
} from './palettes';

export interface FluidConfig {
  palette: string;
  dissipation: number;
  curl: number;
  splatRadius: number;
}

interface TextureFormat {
  internalFormat: number;
  format: number;
}

interface GLInfo {
  gl: WebGLRenderingContext | WebGL2RenderingContext;
  isWebGL2: boolean;
  halfFloatTexType: number;
  supportLinearFiltering: boolean;
  formatRGBA: TextureFormat;
  formatRG: TextureFormat;
  formatR: TextureFormat;
}

interface FBO {
  texture: WebGLTexture;
  fbo: WebGLFramebuffer;
  width: number;
  height: number;
  texelSizeX: number;
  texelSizeY: number;
  attach: (unit: number) => number;
}

interface DoubleFBO {
  width: number;
  height: number;
  texelSizeX: number;
  texelSizeY: number;
  read: FBO;
  write: FBO;
  swap: () => void;
}

interface ShaderProgram {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
  bind: () => void;
}

interface PointerState {
  id: number;
  texcoordX: number;
  texcoordY: number;
  prevTexcoordX: number;
  prevTexcoordY: number;
  deltaX: number;
  deltaY: number;
  down: boolean;
  moved: boolean;
  color: RGB;
  colorPhase: number;
}

const BASE_VERTEX_SHADER = `
  precision highp float;
  attribute vec2 aPosition;
  varying vec2 vUv;
  varying vec2 vL;
  varying vec2 vR;
  varying vec2 vT;
  varying vec2 vB;
  uniform vec2 texelSize;

  void main () {
    vUv = aPosition * 0.5 + 0.5;
    vL = vUv - vec2(texelSize.x, 0.0);
    vR = vUv + vec2(texelSize.x, 0.0);
    vT = vUv + vec2(0.0, texelSize.y);
    vB = vUv - vec2(0.0, texelSize.y);
    gl_Position = vec4(aPosition, 0.0, 1.0);
  }
`;

const COPY_SHADER = `
  precision mediump float;
  precision mediump sampler2D;
  varying highp vec2 vUv;
  uniform sampler2D uTexture;

  void main () {
    gl_FragColor = texture2D(uTexture, vUv);
  }
`;

const CLEAR_SHADER = `
  precision mediump float;
  precision mediump sampler2D;
  varying highp vec2 vUv;
  uniform sampler2D uTexture;
  uniform float value;

  void main () {
    gl_FragColor = value * texture2D(uTexture, vUv);
  }
`;

const SPLAT_SHADER = `
  precision highp float;
  precision highp sampler2D;
  varying vec2 vUv;
  uniform sampler2D uTarget;
  uniform float aspectRatio;
  uniform vec3 color;
  uniform vec2 point;
  uniform float radius;

  void main () {
    vec2 p = vUv - point.xy;
    p.x *= aspectRatio;
    vec3 splat = exp(-dot(p, p) / radius) * color;
    vec3 base = texture2D(uTarget, vUv).xyz;
    gl_FragColor = vec4(base + splat, 1.0);
  }
`;

const ADVECTION_SHADER = `
  precision highp float;
  precision highp sampler2D;
  varying vec2 vUv;
  uniform sampler2D uVelocity;
  uniform sampler2D uSource;
  uniform vec2 texelSize;
  uniform vec2 dyeTexelSize;
  uniform float dt;
  uniform float dissipation;

  vec4 bilerp (sampler2D sam, vec2 uv, vec2 tsize) {
    vec2 st = uv / tsize - 0.5;
    vec2 iuv = floor(st);
    vec2 fuv = fract(st);

    vec4 a = texture2D(sam, (iuv + vec2(0.5, 0.5)) * tsize);
    vec4 b = texture2D(sam, (iuv + vec2(1.5, 0.5)) * tsize);
    vec4 c = texture2D(sam, (iuv + vec2(0.5, 1.5)) * tsize);
    vec4 d = texture2D(sam, (iuv + vec2(1.5, 1.5)) * tsize);

    return mix(mix(a, b, fuv.x), mix(c, d, fuv.x), fuv.y);
  }

  void main () {
    #ifdef MANUAL_FILTERING
      vec2 coord = vUv - dt * bilerp(uVelocity, vUv, texelSize).xy * texelSize;
      vec4 result = bilerp(uSource, coord, dyeTexelSize);
    #else
      vec2 coord = vUv - dt * texture2D(uVelocity, vUv).xy * texelSize;
      vec4 result = texture2D(uSource, coord);
    #endif
    float decay = 1.0 + dissipation * dt;
    gl_FragColor = result / decay;
  }
`;

const DIVERGENCE_SHADER = `
  precision mediump float;
  precision mediump sampler2D;
  varying highp vec2 vUv;
  varying highp vec2 vL;
  varying highp vec2 vR;
  varying highp vec2 vT;
  varying highp vec2 vB;
  uniform sampler2D uVelocity;

  void main () {
    float L = texture2D(uVelocity, vL).x;
    float R = texture2D(uVelocity, vR).x;
    float T = texture2D(uVelocity, vT).y;
    float B = texture2D(uVelocity, vB).y;

    vec2 C = texture2D(uVelocity, vUv).xy;
    if (vL.x < 0.0) { L = -C.x; }
    if (vR.x > 1.0) { R = -C.x; }
    if (vT.y > 1.0) { T = -C.y; }
    if (vB.y < 0.0) { B = -C.y; }

    float div = 0.5 * (R - L + T - B);
    gl_FragColor = vec4(div, 0.0, 0.0, 1.0);
  }
`;

const CURL_SHADER = `
  precision mediump float;
  precision mediump sampler2D;
  varying highp vec2 vUv;
  varying highp vec2 vL;
  varying highp vec2 vR;
  varying highp vec2 vT;
  varying highp vec2 vB;
  uniform sampler2D uVelocity;

  void main () {
    float L = texture2D(uVelocity, vL).y;
    float R = texture2D(uVelocity, vR).y;
    float T = texture2D(uVelocity, vT).x;
    float B = texture2D(uVelocity, vB).x;
    float vorticity = R - L - T + B;
    gl_FragColor = vec4(0.5 * vorticity, 0.0, 0.0, 1.0);
  }
`;

const VORTICITY_SHADER = `
  precision highp float;
  precision highp sampler2D;
  varying vec2 vUv;
  varying vec2 vL;
  varying vec2 vR;
  varying vec2 vT;
  varying vec2 vB;
  uniform sampler2D uVelocity;
  uniform sampler2D uCurl;
  uniform float curl;
  uniform float dt;

  void main () {
    float L = texture2D(uCurl, vL).x;
    float R = texture2D(uCurl, vR).x;
    float T = texture2D(uCurl, vT).x;
    float B = texture2D(uCurl, vB).x;
    float C = texture2D(uCurl, vUv).x;

    vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
    force /= length(force) + 0.0001;
    force *= curl * C;
    force.y *= -1.0;

    vec2 velocity = texture2D(uVelocity, vUv).xy;
    velocity += force * dt;
    velocity = min(max(velocity, -1000.0), 1000.0);
    gl_FragColor = vec4(velocity, 0.0, 1.0);
  }
`;

const PRESSURE_SHADER = `
  precision mediump float;
  precision mediump sampler2D;
  varying highp vec2 vUv;
  varying highp vec2 vL;
  varying highp vec2 vR;
  varying highp vec2 vT;
  varying highp vec2 vB;
  uniform sampler2D uPressure;
  uniform sampler2D uDivergence;

  void main () {
    float L = texture2D(uPressure, vL).x;
    float R = texture2D(uPressure, vR).x;
    float T = texture2D(uPressure, vT).x;
    float B = texture2D(uPressure, vB).x;
    float divergence = texture2D(uDivergence, vUv).x;
    float pressure = (L + R + B + T - divergence) * 0.25;
    gl_FragColor = vec4(pressure, 0.0, 0.0, 1.0);
  }
`;

const GRADIENT_SUBTRACT_SHADER = `
  precision mediump float;
  precision mediump sampler2D;
  varying highp vec2 vUv;
  varying highp vec2 vL;
  varying highp vec2 vR;
  varying highp vec2 vT;
  varying highp vec2 vB;
  uniform sampler2D uPressure;
  uniform sampler2D uVelocity;

  void main () {
    float L = texture2D(uPressure, vL).x;
    float R = texture2D(uPressure, vR).x;
    float T = texture2D(uPressure, vT).x;
    float B = texture2D(uPressure, vB).x;
    vec2 velocity = texture2D(uVelocity, vUv).xy;
    velocity.xy -= vec2(R - L, T - B);
    gl_FragColor = vec4(velocity, 0.0, 1.0);
  }
`;

const DISPLAY_SHADER = `
  precision highp float;
  precision highp sampler2D;
  varying vec2 vUv;
  varying vec2 vL;
  varying vec2 vR;
  varying vec2 vT;
  varying vec2 vB;
  uniform sampler2D uTexture;
  uniform vec2 texelSize;
  uniform vec3 uBgColor;
  uniform float uLightMode;
  uniform float uInkStrength;

  float hash12 (vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  void main () {
    vec3 c = max(texture2D(uTexture, vUv).rgb, vec3(0.0));

    // Gentle normal-based relief shading for liquid volume
    vec3 lc = texture2D(uTexture, vL).rgb;
    vec3 rc = texture2D(uTexture, vR).rgb;
    vec3 tc = texture2D(uTexture, vT).rgb;
    vec3 bc = texture2D(uTexture, vB).rgb;

    float dx = length(rc) - length(lc);
    float dy = length(tc) - length(bc);
    vec3 n = normalize(vec3(dx, dy, 0.045));
    vec3 l = normalize(vec3(0.35, 0.65, 1.0));
    float diffuse = clamp(dot(n, l), 0.72, 1.18);

    if (uLightMode > 0.5) {
      // Warm xuan-paper texture + Beer-Lambert sumi-e ink absorption
      vec2 paperCoord = gl_FragCoord.xy * 0.35;
      float grain = (hash12(floor(paperCoord)) - 0.5) * 0.022;
      float fiber = sin(gl_FragCoord.y * 0.08 + hash12(floor(gl_FragCoord.xy * 0.04)) * 6.2831) * 0.008;
      vec3 paper = clamp(uBgColor + vec3(grain + fiber), 0.0, 1.0);

      // Ink density and subtle pooling edge
      vec3 absorption = exp(-c * uInkStrength);
      float density = clamp(length(c) * 0.65, 0.0, 1.0);
      float subtleShade = mix(1.0, clamp(diffuse, 0.88, 1.08), density * 0.45);
      vec3 result = paper * absorption * subtleShade;
      // Very subtle vignette for calm tabletop framing
      float dist = length((vUv - 0.5) * vec2(1.15, 1.0));
      result *= 1.0 - smoothstep(0.45, 0.95, dist) * 0.06;
      gl_FragColor = vec4(result, 1.0);
    } else {
      // Dark gallery canvas: subtle volumetric sheen + gentle filmic shoulder
      float mag = max(c.r, max(c.g, c.b));
      vec3 shaded = c * mix(1.0, diffuse, clamp(mag * 0.8, 0.0, 0.65));
      // Add faint specular rim along ridges
      float spec = pow(clamp(dot(n, normalize(vec3(0.25, 0.55, 1.0))), 0.0, 1.0), 12.0) * smoothstep(0.08, 0.75, mag) * 0.14;
      shaded += vec3(spec);
      // Soft tone mapping so overlapping swirls remain refined, never blown out
      vec3 mapped = shaded / (1.0 + shaded * 0.38);
      vec3 result = uBgColor + mapped;
      float dist = length((vUv - 0.5) * vec2(1.1, 1.0));
      result *= 1.0 - smoothstep(0.55, 1.0, dist) * 0.18;
      gl_FragColor = vec4(result, 1.0);
    }
  }
`;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function clampRange(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

// Lightweight CPU shadow velocity grid dimensions (32x18 = 576 cells, <0.05ms/frame)
const CPU_GRID_W = 32;
const CPU_GRID_H = 18;
const CPU_VEL_MAX = 1200;
const CPU_SAMPLE_SCALE = 0.0022;

function getResolution(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  resolution: number
): { width: number; height: number } {
  const dw = Math.max(1, gl.drawingBufferWidth);
  const dh = Math.max(1, gl.drawingBufferHeight);
  let aspectRatio = dw / dh;
  if (aspectRatio < 1) aspectRatio = 1 / aspectRatio;
  const min = Math.round(resolution);
  const max = Math.round(resolution * aspectRatio);
  if (dw > dh) {
    return { width: max, height: min };
  }
  return { width: min, height: max };
}

function probeWebGL(canvas: HTMLCanvasElement): GLInfo {
  const params: WebGLContextAttributes = {
    alpha: false,
    depth: false,
    stencil: false,
    antialias: false,
    preserveDrawingBuffer: false,
    powerPreference: 'default',
  };

  const gl2 = canvas.getContext('webgl2', params) as WebGL2RenderingContext | null;
  let gl: WebGLRenderingContext | WebGL2RenderingContext | null = gl2;
  const isWebGL2 = Boolean(gl2);

  if (!gl) {
    gl =
      (canvas.getContext('webgl', params) as WebGLRenderingContext | null) ||
      (canvas.getContext('experimental-webgl', params) as WebGLRenderingContext | null);
  }

  if (!gl) {
    throw new Error('当前浏览器或显卡环境不支持 WebGL');
  }

  let halfFloatTexType: number;
  let supportLinearFiltering = false;
  let formatRGBA: TextureFormat | null = null;
  let formatRG: TextureFormat | null = null;
  let formatR: TextureFormat | null = null;

  if (isWebGL2) {
    const context = gl as WebGL2RenderingContext;
    const extColorFloat = context.getExtension('EXT_color_buffer_float');
    const extColorHalfFloat = context.getExtension('EXT_color_buffer_half_float');
    const extFloatLinear = context.getExtension('OES_texture_float_linear');
    supportLinearFiltering = Boolean(extFloatLinear);
    halfFloatTexType = context.HALF_FLOAT;

    if (extColorFloat || extColorHalfFloat) {
      formatRGBA = getSupportedFormat(
        context,
        context.RGBA16F,
        context.RGBA,
        halfFloatTexType
      );
      formatRG = getSupportedFormat(
        context,
        context.RG16F,
        context.RG,
        halfFloatTexType
      );
      formatR = getSupportedFormat(
        context,
        context.R16F,
        context.RED,
        halfFloatTexType
      );
      // In WebGL2, half-float linear filtering is part of core spec
      if (formatRGBA && !supportLinearFiltering) {
        supportLinearFiltering = testLinearFilterSupport(
          context,
          formatRGBA.internalFormat,
          formatRGBA.format,
          halfFloatTexType
        );
      }
    }
  } else {
    const extHalfFloat = gl.getExtension('OES_texture_half_float');
    const extHalfFloatLinear = gl.getExtension('OES_texture_half_float_linear');
    gl.getExtension('EXT_color_buffer_half_float');
    supportLinearFiltering = Boolean(extHalfFloatLinear);
    halfFloatTexType = extHalfFloat ? extHalfFloat.HALF_FLOAT_OES : gl.UNSIGNED_BYTE;

    if (extHalfFloat) {
      formatRGBA = getSupportedFormat(gl, gl.RGBA, gl.RGBA, halfFloatTexType);
      formatRG = formatRGBA;
      formatR = formatRGBA;
    }
  }

  // Graceful fallback to RGBA / UNSIGNED_BYTE if float/half-float FBOs fail
  if (!formatRGBA) {
    halfFloatTexType = gl.UNSIGNED_BYTE;
    formatRGBA = { internalFormat: gl.RGBA, format: gl.RGBA };
    formatRG = formatRGBA;
    formatR = formatRGBA;
    supportLinearFiltering = true;
  }

  if (!formatRG) formatRG = formatRGBA;
  if (!formatR) formatR = formatRGBA;

  return {
    gl,
    isWebGL2,
    halfFloatTexType,
    supportLinearFiltering,
    formatRGBA,
    formatRG,
    formatR,
  };
}

function getSupportedFormat(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  internalFormat: number,
  format: number,
  type: number
): TextureFormat | null {
  if (!supportRenderTextureFormat(gl, internalFormat, format, type)) {
    if (gl instanceof WebGL2RenderingContext) {
      switch (internalFormat) {
        case gl.R16F:
          return getSupportedFormat(gl, gl.RG16F, gl.RG, type);
        case gl.RG16F:
          return getSupportedFormat(gl, gl.RGBA16F, gl.RGBA, type);
        default:
          return null;
      }
    }
    return null;
  }
  return { internalFormat, format };
}

function supportRenderTextureFormat(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  internalFormat: number,
  format: number,
  type: number
): boolean {
  const texture = gl.createTexture();
  if (!texture) return false;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, 4, 4, 0, format, type, null);

  const fbo = gl.createFramebuffer();
  if (!fbo) {
    gl.deleteTexture(texture);
    return false;
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    texture,
    0
  );

  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.deleteFramebuffer(fbo);
  gl.deleteTexture(texture);

  return status === gl.FRAMEBUFFER_COMPLETE;
}

function testLinearFilterSupport(
  gl: WebGL2RenderingContext,
  internalFormat: number,
  format: number,
  type: number
): boolean {
  const texture = gl.createTexture();
  if (!texture) return false;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, 4, 4, 0, format, type, null);
  const err = gl.getError();
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.deleteTexture(texture);
  return err === gl.NO_ERROR;
}

export class FluidSimulation {
  private readonly canvas: HTMLCanvasElement;
  private readonly info: GLInfo;
  private readonly gl: WebGLRenderingContext | WebGL2RenderingContext;

  private readonly simResolution: number;
  private readonly dyeResolution: number;
  private readonly pressureIterations = 18;
  private readonly splatForce = 6200;

  private config: FluidConfig;
  private palette: FluidPalette;
  private disposed = false;

  // Resource tracking for complete cleanup
  private readonly textures: WebGLTexture[] = [];
  private readonly framebuffers: WebGLFramebuffer[] = [];
  private readonly buffers: WebGLBuffer[] = [];
  private readonly programs: WebGLProgram[] = [];
  private readonly shaders: WebGLShader[] = [];

  private quadVertexBuffer!: WebGLBuffer;
  private quadIndexBuffer!: WebGLBuffer;

  private copyProgram!: ShaderProgram;
  private clearProgram!: ShaderProgram;
  private splatProgram!: ShaderProgram;
  private advectionProgram!: ShaderProgram;
  private divergenceProgram!: ShaderProgram;
  private curlProgram!: ShaderProgram;
  private vorticityProgram!: ShaderProgram;
  private pressureProgram!: ShaderProgram;
  private gradientSubtractProgram!: ShaderProgram;
  private displayProgram!: ShaderProgram;

  private dye!: DoubleFBO;
  private velocity!: DoubleFBO;
  private divergence!: FBO;
  private curl!: FBO;
  private pressure!: DoubleFBO;

  private readonly pointers = new Map<number, PointerState>();
  private globalColorPhase = Math.random();
  private lastDyeWidth = 0;
  private lastDyeHeight = 0;

  // CPU shadow velocity grid stored in WebGL UV space (row 0 = bottom / y=0, row H-1 = top / y=1).
  // `sampleVelocity(screenX01, screenY01)` handles the Y-flip so callers work in screen space (0=top..1=bottom).
  private readonly cpuVelX = new Float32Array(CPU_GRID_W * CPU_GRID_H);
  private readonly cpuVelY = new Float32Array(CPU_GRID_W * CPU_GRID_H);
  private readonly cpuTmpX = new Float32Array(CPU_GRID_W * CPU_GRID_H);
  private readonly cpuTmpY = new Float32Array(CPU_GRID_W * CPU_GRID_H);

  constructor(canvas: HTMLCanvasElement, initialConfig: FluidConfig) {
    this.canvas = canvas;
    this.config = { ...initialConfig };
    this.palette = getFluidPalette(initialConfig.palette);

    const isNarrow = window.innerWidth < 600;
    this.simResolution = isNarrow ? 96 : 128;
    this.dyeResolution = isNarrow ? 384 : 512;

    this.info = probeWebGL(canvas);
    this.gl = this.info.gl;

    this.initQuad();
    this.initPrograms();
    this.resize(true);
    this.seedOpeningSwirl();
  }

  private compileShader(
    type: number,
    source: string,
    defines?: string[]
  ): WebGLShader {
    const { gl } = this;
    const prefix =
      defines && defines.length > 0
        ? defines.map((d) => `#define ${d}\n`).join('')
        : '';
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Unable to create WebGL shader');
    gl.shaderSource(shader, prefix + source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) ?? 'Unknown shader compile error';
      gl.deleteShader(shader);
      throw new Error(`Shader compile error: ${log}`);
    }
    this.shaders.push(shader);
    return shader;
  }

  private createProgram(
    vertexShader: WebGLShader,
    fragmentShader: WebGLShader
  ): ShaderProgram {
    const { gl } = this;
    const program = gl.createProgram();
    if (!program) throw new Error('Unable to create WebGL program');
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.bindAttribLocation(program, 0, 'aPosition');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? 'Unknown program link error';
      gl.deleteProgram(program);
      throw new Error(`Program link error: ${log}`);
    }
    this.programs.push(program);

    const uniforms: Record<string, WebGLUniformLocation | null> = {};
    const uniformCount = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < uniformCount; i++) {
      const info = gl.getActiveUniform(program, i);
      if (info) {
        uniforms[info.name] = gl.getUniformLocation(program, info.name);
      }
    }

    return {
      program,
      uniforms,
      bind: () => gl.useProgram(program),
    };
  }

  private initQuad(): void {
    const { gl } = this;
    const vb = gl.createBuffer();
    if (!vb) throw new Error('Unable to create vertex buffer');
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1]),
      gl.STATIC_DRAW
    );
    this.quadVertexBuffer = vb;
    this.buffers.push(vb);

    const ib = gl.createBuffer();
    if (!ib) throw new Error('Unable to create index buffer');
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(
      gl.ELEMENT_ARRAY_BUFFER,
      new Uint16Array([0, 1, 2, 0, 2, 3]),
      gl.STATIC_DRAW
    );
    this.quadIndexBuffer = ib;
    this.buffers.push(ib);

    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(0);
  }

  private initPrograms(): void {
    const { gl, info } = this;
    const baseVS = this.compileShader(gl.VERTEX_SHADER, BASE_VERTEX_SHADER);
    const copyFS = this.compileShader(gl.FRAGMENT_SHADER, COPY_SHADER);
    const clearFS = this.compileShader(gl.FRAGMENT_SHADER, CLEAR_SHADER);
    const splatFS = this.compileShader(gl.FRAGMENT_SHADER, SPLAT_SHADER);
    const advectionFS = this.compileShader(
      gl.FRAGMENT_SHADER,
      ADVECTION_SHADER,
      info.supportLinearFiltering ? undefined : ['MANUAL_FILTERING']
    );
    const divergenceFS = this.compileShader(gl.FRAGMENT_SHADER, DIVERGENCE_SHADER);
    const curlFS = this.compileShader(gl.FRAGMENT_SHADER, CURL_SHADER);
    const vorticityFS = this.compileShader(gl.FRAGMENT_SHADER, VORTICITY_SHADER);
    const pressureFS = this.compileShader(gl.FRAGMENT_SHADER, PRESSURE_SHADER);
    const gradientFS = this.compileShader(
      gl.FRAGMENT_SHADER,
      GRADIENT_SUBTRACT_SHADER
    );
    const displayFS = this.compileShader(gl.FRAGMENT_SHADER, DISPLAY_SHADER);

    this.copyProgram = this.createProgram(baseVS, copyFS);
    this.clearProgram = this.createProgram(baseVS, clearFS);
    this.splatProgram = this.createProgram(baseVS, splatFS);
    this.advectionProgram = this.createProgram(baseVS, advectionFS);
    this.divergenceProgram = this.createProgram(baseVS, divergenceFS);
    this.curlProgram = this.createProgram(baseVS, curlFS);
    this.vorticityProgram = this.createProgram(baseVS, vorticityFS);
    this.pressureProgram = this.createProgram(baseVS, pressureFS);
    this.gradientSubtractProgram = this.createProgram(baseVS, gradientFS);
    this.displayProgram = this.createProgram(baseVS, displayFS);
  }

  private createFBO(
    width: number,
    height: number,
    internalFormat: number,
    format: number,
    type: number,
    filtering: number
  ): FBO {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0);
    const texture = gl.createTexture();
    if (!texture) throw new Error('Unable to create texture');
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filtering);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filtering);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      internalFormat,
      width,
      height,
      0,
      format,
      type,
      null
    );

    const fbo = gl.createFramebuffer();
    if (!fbo) {
      gl.deleteTexture(texture);
      throw new Error('Unable to create framebuffer');
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      texture,
      0
    );
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT);

    this.textures.push(texture);
    this.framebuffers.push(fbo);

    return {
      texture,
      fbo,
      width,
      height,
      texelSizeX: 1 / width,
      texelSizeY: 1 / height,
      attach: (unit: number) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        return unit;
      },
    };
  }

  private createDoubleFBO(
    width: number,
    height: number,
    internalFormat: number,
    format: number,
    type: number,
    filtering: number
  ): DoubleFBO {
    let fbo1 = this.createFBO(width, height, internalFormat, format, type, filtering);
    let fbo2 = this.createFBO(width, height, internalFormat, format, type, filtering);

    return {
      width,
      height,
      texelSizeX: fbo1.texelSizeX,
      texelSizeY: fbo1.texelSizeY,
      get read() {
        return fbo1;
      },
      set read(v: FBO) {
        fbo1 = v;
      },
      get write() {
        return fbo2;
      },
      set write(v: FBO) {
        fbo2 = v;
      },
      swap() {
        const temp = fbo1;
        fbo1 = fbo2;
        fbo2 = temp;
      },
    };
  }

  private deleteFBO(target: FBO): void {
    const { gl } = this;
    gl.deleteFramebuffer(target.fbo);
    gl.deleteTexture(target.texture);
    const fbIdx = this.framebuffers.indexOf(target.fbo);
    if (fbIdx !== -1) this.framebuffers.splice(fbIdx, 1);
    const txIdx = this.textures.indexOf(target.texture);
    if (txIdx !== -1) this.textures.splice(txIdx, 1);
  }

  private resizeFBO(
    target: FBO,
    w: number,
    h: number,
    internalFormat: number,
    format: number,
    type: number,
    filtering: number
  ): FBO {
    const newFBO = this.createFBO(w, h, internalFormat, format, type, filtering);
    this.copyProgram.bind();
    this.gl.uniform1i(this.copyProgram.uniforms.uTexture, target.attach(0));
    this.blit(newFBO);
    this.deleteFBO(target);
    return newFBO;
  }

  private resizeDoubleFBO(
    target: DoubleFBO,
    w: number,
    h: number,
    internalFormat: number,
    format: number,
    type: number,
    filtering: number
  ): DoubleFBO {
    if (target.width === w && target.height === h) return target;
    target.read = this.resizeFBO(
      target.read,
      w,
      h,
      internalFormat,
      format,
      type,
      filtering
    );
    const oldWrite = target.write;
    target.write = this.createFBO(w, h, internalFormat, format, type, filtering);
    this.deleteFBO(oldWrite);
    target.width = w;
    target.height = h;
    target.texelSizeX = 1 / w;
    target.texelSizeY = 1 / h;
    return target;
  }

  private initFramebuffers(): void {
    const { gl, info } = this;
    const simRes = getResolution(gl, this.simResolution);
    const dyeRes = getResolution(gl, this.dyeResolution);
    const texType = info.halfFloatTexType;
    const rgba = info.formatRGBA;
    const rg = info.formatRG;
    const r = info.formatR;
    const filtering = info.supportLinearFiltering ? gl.LINEAR : gl.NEAREST;

    gl.disable(gl.BLEND);

    if (!this.dye) {
      this.dye = this.createDoubleFBO(
        dyeRes.width,
        dyeRes.height,
        rgba.internalFormat,
        rgba.format,
        texType,
        filtering
      );
    } else {
      this.dye = this.resizeDoubleFBO(
        this.dye,
        dyeRes.width,
        dyeRes.height,
        rgba.internalFormat,
        rgba.format,
        texType,
        filtering
      );
    }

    if (!this.velocity) {
      this.velocity = this.createDoubleFBO(
        simRes.width,
        simRes.height,
        rg.internalFormat,
        rg.format,
        texType,
        filtering
      );
    } else {
      this.velocity = this.resizeDoubleFBO(
        this.velocity,
        simRes.width,
        simRes.height,
        rg.internalFormat,
        rg.format,
        texType,
        filtering
      );
    }

    if (this.divergence) this.deleteFBO(this.divergence);
    if (this.curl) this.deleteFBO(this.curl);
    if (this.pressure) {
      this.deleteFBO(this.pressure.read);
      this.deleteFBO(this.pressure.write);
    }

    this.divergence = this.createFBO(
      simRes.width,
      simRes.height,
      r.internalFormat,
      r.format,
      texType,
      gl.NEAREST
    );
    this.curl = this.createFBO(
      simRes.width,
      simRes.height,
      r.internalFormat,
      r.format,
      texType,
      gl.NEAREST
    );
    this.pressure = this.createDoubleFBO(
      simRes.width,
      simRes.height,
      r.internalFormat,
      r.format,
      texType,
      gl.NEAREST
    );

    this.lastDyeWidth = dyeRes.width;
    this.lastDyeHeight = dyeRes.height;
  }

  private blit(target: FBO | null, clear = false): void {
    const { gl } = this;
    if (target === null) {
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    } else {
      gl.viewport(0, 0, target.width, target.height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    }
    if (clear) {
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
  }

  public updateConfig(next: FluidConfig): void {
    const paletteChanged = next.palette !== this.config.palette;
    this.config = { ...next };
    if (paletteChanged) {
      this.palette = getFluidPalette(next.palette);
      // Softly clear & re-seed when switching between light ink paper and dark canvas
      this.reset();
    }
  }

  public resize(force = false): void {
    if (this.disposed) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const width = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const height = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (force || this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      const nextDye = getResolution(this.gl, this.dyeResolution);
      if (
        force ||
        !this.dye ||
        nextDye.width !== this.lastDyeWidth ||
        nextDye.height !== this.lastDyeHeight
      ) {
        this.initFramebuffers();
      }
    }
  }

  private clearAllBuffers(): void {
    const { gl } = this;
    gl.clearColor(0, 0, 0, 1);
    const targets: FBO[] = [
      this.dye.read,
      this.dye.write,
      this.velocity.read,
      this.velocity.write,
      this.divergence,
      this.curl,
      this.pressure.read,
      this.pressure.write,
    ];
    for (const fbo of targets) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo.fbo);
      gl.viewport(0, 0, fbo.width, fbo.height);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private seedOpeningSwirl(): void {
    const count = 5;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + 0.4;
      const radius = 0.22 + (i % 2) * 0.06;
      const x = 0.54 + Math.cos(angle) * radius * 0.9;
      const y = 0.5 + Math.sin(angle) * radius * 0.85;
      const dx = -Math.sin(angle) * 420;
      const dy = Math.cos(angle) * 420;
      const color = samplePaletteColor(this.palette, this.globalColorPhase + i / count);
      this.splatAt(x, y, dx, dy, color, 1.35);
    }
    this.globalColorPhase = (this.globalColorPhase + 0.17) % 1;
  }

  private clearCpuVelocity(): void {
    this.cpuVelX.fill(0);
    this.cpuVelY.fill(0);
    this.cpuTmpX.fill(0);
    this.cpuTmpY.fill(0);
  }

  private injectCpuVelocity(
    uvX: number,
    uvY: number,
    dx: number,
    dy: number
  ): void {
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    const scaleX = aspect > 1 ? aspect : 1;
    const scaleY = aspect < 1 ? 1 / aspect : 1;
    const sigma = 0.068 + this.config.splatRadius * 0.085;
    const invTwoSigmaSq = 1 / (2 * sigma * sigma);
    const gain = 0.18;

    const cx = uvX * (CPU_GRID_W - 1);
    const cy = uvY * (CPU_GRID_H - 1);
    const rx = Math.min(5, Math.ceil((sigma * 2.5 * (CPU_GRID_W - 1)) / scaleX));
    const ry = Math.min(4, Math.ceil((sigma * 2.5 * (CPU_GRID_H - 1)) / scaleY));
    const iMin = Math.max(0, Math.floor(cx) - rx);
    const iMax = Math.min(CPU_GRID_W - 1, Math.ceil(cx) + rx);
    const jMin = Math.max(0, Math.floor(cy) - ry);
    const jMax = Math.min(CPU_GRID_H - 1, Math.ceil(cy) + ry);

    for (let j = jMin; j <= jMax; j++) {
      const dv = (j / (CPU_GRID_H - 1) - uvY) * scaleY;
      const rowOffset = j * CPU_GRID_W;
      for (let i = iMin; i <= iMax; i++) {
        const du = (i / (CPU_GRID_W - 1) - uvX) * scaleX;
        const w = Math.exp(-(du * du + dv * dv) * invTwoSigmaSq);
        if (w < 0.01) continue;
        const idx = rowOffset + i;
        this.cpuVelX[idx] = clampRange(
          this.cpuVelX[idx] + dx * w * gain,
          -CPU_VEL_MAX,
          CPU_VEL_MAX
        );
        this.cpuVelY[idx] = clampRange(
          this.cpuVelY[idx] + dy * w * gain,
          -CPU_VEL_MAX,
          CPU_VEL_MAX
        );
      }
    }
  }

  private stepCpuVelocity(dt: number): void {
    const damp = Math.exp(-dt * 1.45);
    const diff = Math.min(0.45, dt * 4.2);
    const keep = 1 - diff;
    const vx = this.cpuVelX;
    const vy = this.cpuVelY;
    const tx = this.cpuTmpX;
    const ty = this.cpuTmpY;

    for (let j = 0; j < CPU_GRID_H; j++) {
      const row = j * CPU_GRID_W;
      const rowB = (j > 0 ? j - 1 : 0) * CPU_GRID_W;
      const rowT = (j < CPU_GRID_H - 1 ? j + 1 : CPU_GRID_H - 1) * CPU_GRID_W;
      for (let i = 0; i < CPU_GRID_W; i++) {
        const iL = i > 0 ? i - 1 : 0;
        const iR = i < CPU_GRID_W - 1 ? i + 1 : CPU_GRID_W - 1;
        const idx = row + i;
        const avgX = 0.25 * (vx[row + iL] + vx[row + iR] + vx[rowB + i] + vx[rowT + i]);
        const avgY = 0.25 * (vy[row + iL] + vy[row + iR] + vy[rowB + i] + vy[rowT + i]);
        tx[idx] = (vx[idx] * keep + avgX * diff) * damp;
        ty[idx] = (vy[idx] * keep + avgY * diff) * damp;
      }
    }

    vx.set(tx);
    vy.set(ty);
  }

  /**
   * Bilinearly sample the CPU shadow fluid velocity in **screen space**:
   * `screenX01`: 0 = left edge, 1 = right edge.
   * `screenY01`: 0 = top edge, 1 = bottom edge.
   * Returns `{ vx, vy }` where positive `vx` moves right and positive `vy` moves DOWN on screen.
   */
  public sampleVelocity(screenX01: number, screenY01: number): { vx: number; vy: number } {
    const u = clamp01(screenX01) * (CPU_GRID_W - 1);
    const v = clamp01(1 - screenY01) * (CPU_GRID_H - 1);

    const i0 = Math.floor(u);
    const j0 = Math.floor(v);
    const i1 = Math.min(CPU_GRID_W - 1, i0 + 1);
    const j1 = Math.min(CPU_GRID_H - 1, j0 + 1);
    const fx = u - i0;
    const fy = v - j0;

    const r0 = j0 * CPU_GRID_W;
    const r1 = j1 * CPU_GRID_W;

    const x00 = this.cpuVelX[r0 + i0];
    const x10 = this.cpuVelX[r0 + i1];
    const x01 = this.cpuVelX[r1 + i0];
    const x11 = this.cpuVelX[r1 + i1];

    const y00 = this.cpuVelY[r0 + i0];
    const y10 = this.cpuVelY[r0 + i1];
    const y01 = this.cpuVelY[r1 + i0];
    const y11 = this.cpuVelY[r1 + i1];

    const gx = (x00 + (x10 - x00) * fx) * (1 - fy) + (x01 + (x11 - x01) * fx) * fy;
    const gy = (y00 + (y10 - y00) * fx) * (1 - fy) + (y01 + (y11 - y01) * fx) * fy;

    return {
      vx: gx * CPU_SAMPLE_SCALE,
      vy: -gy * CPU_SAMPLE_SCALE,
    };
  }

  /**
   * Trigger a celebratory radial burst of 6 colorful ink splats at normalized **screen space** coords.
   * `screenX01`: 0 = left, 1 = right; `screenY01`: 0 = top, 1 = bottom.
   */
  public triggerBurstAt(screenX01: number, screenY01: number): void {
    if (this.disposed) return;
    const uvX = clamp01(screenX01);
    const uvY = clamp01(1 - screenY01);
    const count = 6;
    const baseAngle = Math.random() * Math.PI * 2;
    for (let i = 0; i < count; i++) {
      const angle = baseAngle + (i / count) * Math.PI * 2;
      const offset = 0.016;
      const px = clamp01(uvX + Math.cos(angle) * offset);
      const py = clamp01(uvY + Math.sin(angle) * offset);
      const speed = 440 + Math.random() * 240;
      const dx = Math.cos(angle) * speed;
      const dy = Math.sin(angle) * speed;
      const color = samplePaletteColor(
        this.palette,
        this.globalColorPhase + i / count
      );
      this.splatAt(px, py, dx, dy, color, 1.3);
    }
    this.globalColorPhase = (this.globalColorPhase + 0.23) % 1;
  }

  public reset(): void {
    if (this.disposed) return;
    this.pointers.clear();
    this.clearCpuVelocity();
    this.clearAllBuffers();
    this.seedOpeningSwirl();
    this.render();
  }

  public randomSplats(count = 6): void {
    if (this.disposed) return;
    for (let i = 0; i < count; i++) {
      const x = 0.18 + Math.random() * 0.64;
      const y = 0.18 + Math.random() * 0.64;
      const angle = Math.random() * Math.PI * 2;
      const speed = 420 + Math.random() * 580;
      const dx = Math.cos(angle) * speed;
      const dy = Math.sin(angle) * speed;
      const color = samplePaletteColor(this.palette, this.globalColorPhase + i * 0.21);
      this.splatAt(x, y, dx, dy, color, 1.25);
    }
    this.globalColorPhase = (this.globalColorPhase + 0.29) % 1;
  }

  public pointerDown(id: number, clientX: number, clientY: number): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = clamp01((clientX - rect.left) / rect.width);
    const y = clamp01(1 - (clientY - rect.top) / rect.height);
    const colorPhase = (this.globalColorPhase + Math.random() * 0.15) % 1;
    this.globalColorPhase = (this.globalColorPhase + 0.13) % 1;
    this.pointers.set(id, {
      id,
      texcoordX: x,
      texcoordY: y,
      prevTexcoordX: x,
      prevTexcoordY: y,
      deltaX: 0,
      deltaY: 0,
      down: true,
      moved: false,
      color: samplePaletteColor(this.palette, colorPhase),
      colorPhase,
    });
    // Immediate gentle ink blossom on tap/click
    const angle = Math.random() * Math.PI * 2;
    const color = samplePaletteColor(this.palette, colorPhase);
    this.splatAt(x, y, Math.cos(angle) * 160, Math.sin(angle) * 160, color, 0.72);
  }

  public pointerMove(id: number, clientX: number, clientY: number): void {
    const pointer = this.pointers.get(id);
    if (!pointer || !pointer.down) return;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = clamp01((clientX - rect.left) / rect.width);
    const y = clamp01(1 - (clientY - rect.top) / rect.height);

    pointer.prevTexcoordX = pointer.texcoordX;
    pointer.prevTexcoordY = pointer.texcoordY;
    pointer.texcoordX = x;
    pointer.texcoordY = y;

    const aspect = rect.width / rect.height;
    let dx = x - pointer.prevTexcoordX;
    let dy = y - pointer.prevTexcoordY;
    if (aspect < 1) dx *= aspect;
    if (aspect > 1) dy /= aspect;

    // Gentle inertia blend so strokes feel fluid and silky
    pointer.deltaX = pointer.deltaX * 0.25 + dx * 0.75;
    pointer.deltaY = pointer.deltaY * 0.25 + dy * 0.75;
    pointer.moved = Math.abs(dx) > 0.0001 || Math.abs(dy) > 0.0001;
    pointer.colorPhase = (pointer.colorPhase + Math.hypot(dx, dy) * 0.55) % 1;
    pointer.color = samplePaletteColor(this.palette, pointer.colorPhase);
  }

  public pointerUp(id: number): void {
    this.pointers.delete(id);
  }

  private correctRadius(radius: number): number {
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    if (aspect > 1) return radius * aspect;
    return radius;
  }

  private splatAt(
    x: number,
    y: number,
    dx: number,
    dy: number,
    color: RGB,
    intensityScale = 1
  ): void {
    this.injectCpuVelocity(x, y, dx, dy);

    const { gl } = this;
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    const radius = this.correctRadius(this.config.splatRadius / 100);

    this.splatProgram.bind();
    gl.uniform1i(this.splatProgram.uniforms.uTarget, this.velocity.read.attach(0));
    gl.uniform1f(this.splatProgram.uniforms.aspectRatio, aspect);
    gl.uniform2f(this.splatProgram.uniforms.point, x, y);
    gl.uniform3f(this.splatProgram.uniforms.color, dx, dy, 0);
    gl.uniform1f(this.splatProgram.uniforms.radius, radius);
    this.blit(this.velocity.write);
    this.velocity.swap();

    const dyeScale = this.palette.dyeIntensity * intensityScale;
    gl.uniform1i(this.splatProgram.uniforms.uTarget, this.dye.read.attach(0));
    gl.uniform3f(
      this.splatProgram.uniforms.color,
      color.r * dyeScale,
      color.g * dyeScale,
      color.b * dyeScale
    );
    this.blit(this.dye.write);
    this.dye.swap();
  }

  private applyInputs(): void {
    for (const pointer of this.pointers.values()) {
      if (pointer.moved) {
        pointer.moved = false;
        const dx = pointer.deltaX * this.splatForce;
        const dy = pointer.deltaY * this.splatForce;
        this.splatAt(
          pointer.texcoordX,
          pointer.texcoordY,
          dx,
          dy,
          pointer.color,
          0.9
        );
      }
    }
  }

  public step(rawDt: number): void {
    if (this.disposed) return;
    const dt = Math.min(Math.max(rawDt, 0.001), 0.033);
    this.resize(false);
    this.applyInputs();
    this.stepCpuVelocity(dt);
    this.simulate(dt);
    this.render();
  }

  private simulate(dt: number): void {
    const { gl } = this;
    gl.disable(gl.BLEND);

    // Curl
    this.curlProgram.bind();
    gl.uniform2f(
      this.curlProgram.uniforms.texelSize,
      this.velocity.texelSizeX,
      this.velocity.texelSizeY
    );
    gl.uniform1i(this.curlProgram.uniforms.uVelocity, this.velocity.read.attach(0));
    this.blit(this.curl);

    // Vorticity confinement
    this.vorticityProgram.bind();
    gl.uniform2f(
      this.vorticityProgram.uniforms.texelSize,
      this.velocity.texelSizeX,
      this.velocity.texelSizeY
    );
    gl.uniform1i(
      this.vorticityProgram.uniforms.uVelocity,
      this.velocity.read.attach(0)
    );
    gl.uniform1i(this.vorticityProgram.uniforms.uCurl, this.curl.attach(1));
    gl.uniform1f(this.vorticityProgram.uniforms.curl, this.config.curl);
    gl.uniform1f(this.vorticityProgram.uniforms.dt, dt);
    this.blit(this.velocity.write);
    this.velocity.swap();

    // Divergence
    this.divergenceProgram.bind();
    gl.uniform2f(
      this.divergenceProgram.uniforms.texelSize,
      this.velocity.texelSizeX,
      this.velocity.texelSizeY
    );
    gl.uniform1i(
      this.divergenceProgram.uniforms.uVelocity,
      this.velocity.read.attach(0)
    );
    this.blit(this.divergence);

    // Clear pressure slightly for warm stability
    this.clearProgram.bind();
    gl.uniform1i(this.clearProgram.uniforms.uTexture, this.pressure.read.attach(0));
    gl.uniform1f(this.clearProgram.uniforms.value, 0.8);
    this.blit(this.pressure.write);
    this.pressure.swap();

    // Pressure Jacobi iterations
    this.pressureProgram.bind();
    gl.uniform2f(
      this.pressureProgram.uniforms.texelSize,
      this.velocity.texelSizeX,
      this.velocity.texelSizeY
    );
    gl.uniform1i(this.pressureProgram.uniforms.uDivergence, this.divergence.attach(0));
    for (let i = 0; i < this.pressureIterations; i++) {
      gl.uniform1i(
        this.pressureProgram.uniforms.uPressure,
        this.pressure.read.attach(1)
      );
      this.blit(this.pressure.write);
      this.pressure.swap();
    }

    // Gradient subtract (project velocity to divergence-free field)
    this.gradientSubtractProgram.bind();
    gl.uniform2f(
      this.gradientSubtractProgram.uniforms.texelSize,
      this.velocity.texelSizeX,
      this.velocity.texelSizeY
    );
    gl.uniform1i(
      this.gradientSubtractProgram.uniforms.uPressure,
      this.pressure.read.attach(0)
    );
    gl.uniform1i(
      this.gradientSubtractProgram.uniforms.uVelocity,
      this.velocity.read.attach(1)
    );
    this.blit(this.velocity.write);
    this.velocity.swap();

    // Advect velocity
    this.advectionProgram.bind();
    gl.uniform2f(
      this.advectionProgram.uniforms.texelSize,
      this.velocity.texelSizeX,
      this.velocity.texelSizeY
    );
    if (!this.info.supportLinearFiltering) {
      gl.uniform2f(
        this.advectionProgram.uniforms.dyeTexelSize,
        this.velocity.texelSizeX,
        this.velocity.texelSizeY
      );
    }
    const velocityUnit = this.velocity.read.attach(0);
    gl.uniform1i(this.advectionProgram.uniforms.uVelocity, velocityUnit);
    gl.uniform1i(this.advectionProgram.uniforms.uSource, velocityUnit);
    gl.uniform1f(this.advectionProgram.uniforms.dt, dt);
    gl.uniform1f(
      this.advectionProgram.uniforms.dissipation,
      this.config.dissipation * 0.45
    );
    this.blit(this.velocity.write);
    this.velocity.swap();

    // Advect dye
    if (!this.info.supportLinearFiltering) {
      gl.uniform2f(
        this.advectionProgram.uniforms.dyeTexelSize,
        this.dye.texelSizeX,
        this.dye.texelSizeY
      );
    }
    gl.uniform1i(
      this.advectionProgram.uniforms.uVelocity,
      this.velocity.read.attach(0)
    );
    gl.uniform1i(this.advectionProgram.uniforms.uSource, this.dye.read.attach(1));
    gl.uniform1f(
      this.advectionProgram.uniforms.dissipation,
      this.config.dissipation * 0.35
    );
    this.blit(this.dye.write);
    this.dye.swap();
  }

  public render(): void {
    if (this.disposed) return;
    const { gl } = this;
    const bg = this.palette.background;
    const isLight = this.palette.canvasTheme === 'light';

    gl.disable(gl.BLEND);
    this.displayProgram.bind();
    gl.uniform2f(
      this.displayProgram.uniforms.texelSize,
      1 / Math.max(1, gl.drawingBufferWidth),
      1 / Math.max(1, gl.drawingBufferHeight)
    );
    gl.uniform1i(this.displayProgram.uniforms.uTexture, this.dye.read.attach(0));
    gl.uniform3f(this.displayProgram.uniforms.uBgColor, bg.r, bg.g, bg.b);
    gl.uniform1f(this.displayProgram.uniforms.uLightMode, isLight ? 1.0 : 0.0);
    gl.uniform1f(
      this.displayProgram.uniforms.uInkStrength,
      this.palette.inkStrength
    );
    this.blit(null);
  }

  public captureFrame(): string | null {
    if (this.disposed) return null;
    this.render();
    try {
      return this.canvas.toDataURL('image/png');
    } catch {
      return null;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pointers.clear();

    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    gl.useProgram(null);

    for (const fbo of this.framebuffers) {
      gl.deleteFramebuffer(fbo);
    }
    for (const tex of this.textures) {
      gl.deleteTexture(tex);
    }
    if (this.quadVertexBuffer) gl.deleteBuffer(this.quadVertexBuffer);
    if (this.quadIndexBuffer) gl.deleteBuffer(this.quadIndexBuffer);
    for (const buf of this.buffers) {
      if (buf !== this.quadVertexBuffer && buf !== this.quadIndexBuffer) {
        gl.deleteBuffer(buf);
      }
    }
    for (const prog of this.programs) {
      gl.deleteProgram(prog);
    }
    for (const shader of this.shaders) {
      gl.deleteShader(shader);
    }

    this.framebuffers.length = 0;
    this.textures.length = 0;
    this.buffers.length = 0;
    this.programs.length = 0;
    this.shaders.length = 0;

    // Release backing store cleanly without triggering WEBGL_lose_context warnings
    this.canvas.width = 0;
    this.canvas.height = 0;
  }
}
