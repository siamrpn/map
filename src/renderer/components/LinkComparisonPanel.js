/**
 * 链路精度对比面板
 * - 端点位置误差 + 总长度误差
 * - 中间站点误差：输入正确经纬度，在地图上手动标记位置，计算偏差
 */

(function () {
  'use strict';

  // ============================================================
  // 内嵌计算工具（renderer 为 IIFE 环境，无法 import）
  // ============================================================

  const WGS84_A = 6378137.0;
  const WGS84_B = 6356752.31424518;
  const WGS84_F = (WGS84_A - WGS84_B) / WGS84_A;
  const GCJ_A = 6378245.0;
  const GCJ_EE = 0.00669342162296594323;
  const BD_PI = Math.PI * 3000 / 180;

  function toRad(deg) { return deg * Math.PI / 180; }

  /** Vincenty 逆算法，返回两点大地线距离（米） */
  function vincentyDist(lng1, lat1, lng2, lat2) {
    const L = toRad(lng2 - lng1);
    const U1 = Math.atan((1 - WGS84_F) * Math.tan(toRad(lat1)));
    const U2 = Math.atan((1 - WGS84_F) * Math.tan(toRad(lat2)));
    const sinU1 = Math.sin(U1), cosU1 = Math.cos(U1);
    const sinU2 = Math.sin(U2), cosU2 = Math.cos(U2);
    let lam = L, lamPrev, sinSig, cosSig, sig, sinAlpha, cosSqAlpha, cos2SigM;
    for (let i = 0; i < 100; i++) {
      const sinLam = Math.sin(lam), cosLam = Math.cos(lam);
      sinSig = Math.sqrt(Math.pow(cosU2 * sinLam, 2) + Math.pow(cosU1 * sinU2 - sinU1 * cosU2 * cosLam, 2));
      if (sinSig === 0) return 0;
      cosSig = sinU1 * sinU2 + cosU1 * cosU2 * cosLam;
      sig = Math.atan2(sinSig, cosSig);
      sinAlpha = cosU1 * cosU2 * sinLam / sinSig;
      cosSqAlpha = 1 - sinAlpha * sinAlpha;
      cos2SigM = cosSqAlpha !== 0 ? cosSig - 2 * sinU1 * sinU2 / cosSqAlpha : 0;
      const C = WGS84_F / 16 * cosSqAlpha * (4 + WGS84_F * (4 - 3 * cosSqAlpha));
      lamPrev = lam;
      lam = L + (1 - C) * WGS84_F * sinAlpha * (sig + C * sinSig * (cos2SigM + C * cosSig * (-1 + 2 * cos2SigM * cos2SigM)));
      if (Math.abs(lam - lamPrev) < 1e-12) break;
    }
    const uSq = cosSqAlpha * (WGS84_A * WGS84_A - WGS84_B * WGS84_B) / (WGS84_B * WGS84_B);
    const A2 = 1 + uSq / 16384 * (4096 + uSq * (-768 + uSq * (320 - 175 * uSq)));
    const B2 = uSq / 1024 * (256 + uSq * (-128 + uSq * (74 - 47 * uSq)));
    const dSig = B2 * sinSig * (cos2SigM + B2 / 4 * (cosSig * (-1 + 2 * cos2SigM * cos2SigM) - B2 / 6 * cos2SigM * (-3 + 4 * sinSig * sinSig) * (-3 + 4 * cos2SigM * cos2SigM)));
    return WGS84_B * A2 * (sig - dSig);
  }

  /** 路径总长度（Vincenty，points = [[lng,lat],...]） */
  function pathLengthPrecise(points) {
    let total = 0;
    for (let i = 0; i < points.length - 1; i++)
      total += vincentyDist(points[i][0], points[i][1], points[i + 1][0], points[i + 1][1]);
    return total;
  }

  // -- 坐标系转换 --
  function gcjInChina(lng, lat) { return lng > 73.66 && lng < 135.05 && lat > 3.86 && lat < 53.55; }
  function gcjTransLat(lng, lat) {
    let d = -100 + 2 * lng + 3 * lat + 0.2 * lat * lat + 0.1 * lng * lat + 0.2 * Math.sqrt(Math.abs(lng));
    d += (20 * Math.sin(6 * lng * Math.PI) + 20 * Math.sin(2 * lng * Math.PI)) * 2 / 3;
    d += (20 * Math.sin(lat * Math.PI) + 40 * Math.sin(lat / 3 * Math.PI)) * 2 / 3;
    d += (160 * Math.sin(lat / 12 * Math.PI) + 320 * Math.sin(lat * Math.PI / 30)) * 2 / 3;
    return d;
  }
  function gcjTransLng(lng, lat) {
    let d = 300 + lng + 2 * lat + 0.1 * lng * lng + 0.1 * lng * lat + 0.1 * Math.sqrt(Math.abs(lng));
    d += (20 * Math.sin(6 * lng * Math.PI) + 20 * Math.sin(2 * lng * Math.PI)) * 2 / 3;
    d += (20 * Math.sin(lng * Math.PI) + 40 * Math.sin(lng / 3 * Math.PI)) * 2 / 3;
    d += (150 * Math.sin(lng / 12 * Math.PI) + 300 * Math.sin(lng / 30 * Math.PI)) * 2 / 3;
    return d;
  }
  function wgs84ToGcj02(lng, lat) {
    if (!gcjInChina(lng, lat)) return [lng, lat];
    let dLat = gcjTransLat(lng - 105, lat - 35), dLng = gcjTransLng(lng - 105, lat - 35);
    const radLat = toRad(lat), magic = Math.sin(radLat), sqrtMagic = Math.sqrt(1 - GCJ_EE * magic * magic);
    dLat = (dLat * 180) / ((GCJ_A * (1 - GCJ_EE)) / (sqrtMagic * sqrtMagic * sqrtMagic) * Math.PI);
    dLng = (dLng * 180) / (GCJ_A / sqrtMagic * Math.cos(radLat) * Math.PI);
    return [lng + dLng, lat + dLat];
  }
  function gcj02ToWgs84(lng, lat) {
    if (!gcjInChina(lng, lat)) return [lng, lat];
    let wLng = lng, wLat = lat;
    for (let i = 0; i < 10; i++) {
      const [gLng, gLat] = wgs84ToGcj02(wLng, wLat);
      const dLng = gLng - lng, dLat = gLat - lat;
      wLng -= dLng; wLat -= dLat;
      if (Math.abs(dLng) < 1e-10 && Math.abs(dLat) < 1e-10) break;
    }
    return [wLng, wLat];
  }
  function gcj02ToBd09(lng, lat) {
    const z = Math.sqrt(lng * lng + lat * lat) + 0.00002 * Math.sin(lat * BD_PI);
    const theta = Math.atan2(lat, lng) + 0.000003 * Math.cos(lng * BD_PI);
    return [z * Math.cos(theta) + 0.0065, z * Math.sin(theta) + 0.006];
  }
  function bd09ToGcj02(lng, lat) {
    const x = lng - 0.0065, y = lat - 0.006;
    const z = Math.sqrt(x * x + y * y) - 0.00002 * Math.sin(y * BD_PI);
    const theta = Math.atan2(y, x) - 0.000003 * Math.cos(x * BD_PI);
    return [z * Math.cos(theta), z * Math.sin(theta)];
  }
  function toWGS84(lng, lat, crs) {
    if (crs === 'GCJ02') return gcj02ToWgs84(lng, lat);
    if (crs === 'BD09') return gcj02ToWgs84(...bd09ToGcj02(lng, lat));
    return [lng, lat];
  }

  function fmtDist(m) {
    if (m == null || isNaN(m)) return '—';
    if (m < 1000) return m.toFixed(2) + ' m';
    return (m / 1000).toFixed(4) + ' km';
  }

  function newStation() {
    return { lat: '', lng: '', markedLat: null, markedLng: null, error: null };
  }

  // ============================================================
  // Vue 组件
  // ============================================================

  const LinkComparisonPanel = {
    name: 'LinkComparisonPanel',
    props: { paths: { type: Array, default: () => [] } },

    data() {
      return {
        collapsed: false,
        refCRS: 'WGS84',
        ep1Lat: '', ep1Lng: '',
        ep2Lat: '', ep2Lng: '',
        refLength: '',
        selectedPathIdx: '',
        // 中间站点列表
        stations: [newStation()],
        // -1 = 未在拾取；>=0 = 正在拾取第 i 个站点
        pickingIdx: -1,
        // 对比结果
        result: null,
        errorMsg: '',
        _refLayer: null,
      };
    },

    computed: {
      pathOptions() {
        return (this.paths || []).map((p, i) => ({ label: p.name || `路径 ${i + 1}`, value: i }));
      }
    },

    methods: {
      addStation() {
        this.stations.push(newStation());
      },

      removeStation(i) {
        // 若正在拾取该站点，取消拾取
        if (this.pickingIdx === i) {
          this._cancelPick();
        } else if (this.pickingIdx > i) {
          // 删除了拾取索引之前的条目，索引要减 1
          this.pickingIdx--;
        }
        this.stations.splice(i, 1);
        // 刷新地图标注（移除已删除站点的标记点）
        if (this._refLayer) {
          if (this.result) this.showRefLine();
          else this.clearRefLine();
        }
      },

      /** 内部：取消拾取状态，清理监听和光标 */
      _cancelPick() {
        if (this._pickHandler) {
          window.removeEventListener('coordPicked', this._pickHandler);
          this._pickHandler = null;
        }
        window.isCoordPickMode = false;
        const mapEl = document.getElementById('map-container');
        if (mapEl) mapEl.style.cursor = '';
        this.pickingIdx = -1;
      },

      /** 激活地图拾取模式，监听一次 coordPicked 事件 */
      startPick(i) {
        // 若已有拾取在进行，先取消旧的
        if (this._pickHandler) {
          window.removeEventListener('coordPicked', this._pickHandler);
          this._pickHandler = null;
        }

        this.pickingIdx = i;
        window.isCoordPickMode = true;

        const mapEl = document.getElementById('map-container');
        if (mapEl) mapEl.style.cursor = 'crosshair';

        this._pickHandler = (e) => {
          const { lat, lng } = e.detail;
          const idx = this.pickingIdx;  // 闭包捕获当前 idx
          const st = this.stations[idx];
          if (st) {
            st.markedLat = lat;
            st.markedLng = lng;
            this.calcStationError(idx);
          }
          this.pickingIdx = -1;
          this._pickHandler = null;
          window.isCoordPickMode = false;
          if (mapEl) mapEl.style.cursor = '';
        };

        window.addEventListener('coordPicked', this._pickHandler, { once: true });
      },

      /** 计算第 i 个站点的误差（拾取完成后或修改正确坐标后调用） */
      calcStationError(i) {
        const st = this.stations[i];
        if (st.markedLat == null || st.markedLng == null) return;
        const lat = parseFloat(st.lat);
        const lng = parseFloat(st.lng);
        if (isNaN(lat) || isNaN(lng)) { st.error = null; return; }
        const [wgsLng, wgsLat] = toWGS84(lng, lat, this.refCRS);
        st.error = vincentyDist(st.markedLng, st.markedLat, wgsLng, wgsLat);
      },

      compare() {
        this.errorMsg = '';
        this.result = null;

        const lat1 = parseFloat(this.ep1Lat), lng1 = parseFloat(this.ep1Lng);
        const lat2 = parseFloat(this.ep2Lat), lng2 = parseFloat(this.ep2Lng);
        const refLen = parseFloat(this.refLength);

        if ([lat1, lng1, lat2, lng2].some(isNaN)) { this.errorMsg = '请输入有效的端点坐标'; return; }
        if (isNaN(refLen) || refLen <= 0) { this.errorMsg = '请输入有效的正确长度（米）'; return; }
        if (this.selectedPathIdx === '' || this.selectedPathIdx === null) { this.errorMsg = '请选择要对比的路径'; return; }

        const path = this.paths[this.selectedPathIdx];
        if (!path || !path.points || path.points.length < 2) { this.errorMsg = '所选路径无有效坐标'; return; }

        const [wgsLng1, wgsLat1] = toWGS84(lng1, lat1, this.refCRS);
        const [wgsLng2, wgsLat2] = toWGS84(lng2, lat2, this.refCRS);

        const dispEp1 = path.points[0];
        const dispEp2 = path.points[path.points.length - 1];

        const fwdD1 = vincentyDist(dispEp1[0], dispEp1[1], wgsLng1, wgsLat1);
        const fwdD2 = vincentyDist(dispEp2[0], dispEp2[1], wgsLng2, wgsLat2);
        const revD1 = vincentyDist(dispEp1[0], dispEp1[1], wgsLng2, wgsLat2);
        const revD2 = vincentyDist(dispEp2[0], dispEp2[1], wgsLng1, wgsLat1);

        const isReversed = (revD1 + revD2) < (fwdD1 + fwdD2);
        const startDev = isReversed ? revD1 : fwdD1;
        const endDev   = isReversed ? revD2 : fwdD2;

        const dispLen = pathLengthPrecise(path.points);
        const lenErr = Math.abs(dispLen - refLen);

        const mPerLng = Math.cos(toRad(wgsLat1)) * Math.PI * WGS84_A / 180;
        const mPerLat = Math.PI * WGS84_A / 180;
        const coordDiffLng = dispEp1[0] - wgsLng1;
        const coordDiffLat = dispEp1[1] - wgsLat1;

        this.result = {
          isReversed, startDev, endDev,
          dispLen, refLen, lenErr,
          lenErrPct: (lenErr / refLen) * 100,
          coordDiffLng, coordDiffLat,
          coordDiffLngM: coordDiffLng * mPerLng,
          coordDiffLatM: coordDiffLat * mPerLat,
          refWGS84: { lng1: wgsLng1, lat1: wgsLat1, lng2: wgsLng2, lat2: wgsLat2 }
        };
      },

      showRefLine() {
        if (!window.map || !this.result) return;
        this.clearRefLine();
        const { lng1, lat1, lng2, lat2 } = this.result.refWGS84;
        const layers = [
          L.polyline([[lat1, lng1], [lat2, lng2]], { color: '#00e676', weight: 3, dashArray: '10, 7', opacity: 0.9 }),
          L.circleMarker([lat1, lng1], { radius: 8, color: '#00e676', fillColor: '#00e676', fillOpacity: 0.9 }).bindTooltip('参考端点1（正确）'),
          L.circleMarker([lat2, lng2], { radius: 8, color: '#00e676', fillColor: '#00e676', fillOpacity: 0.9 }).bindTooltip('参考端点2（正确）')
        ];
        // 站点标注：黄色圆=正确位置，白色圆=标记位置，连线
        this.stations.forEach((st, i) => {
          if (st.markedLat == null || st.error == null) return;
          const lat = parseFloat(st.lat), lng = parseFloat(st.lng);
          if (isNaN(lat) || isNaN(lng)) return;
          const [wgsLng, wgsLat] = toWGS84(lng, lat, this.refCRS);
          layers.push(
            L.circleMarker([wgsLat, wgsLng], {
              radius: 7, color: '#ffd600', fillColor: '#ffd600', fillOpacity: 0.9
            }).bindTooltip(`站点${i + 1} 正确位置`),
            L.circleMarker([st.markedLat, st.markedLng], {
              radius: 5, color: '#ffffff', fillColor: '#ffffff', fillOpacity: 0.85
            }).bindTooltip(`站点${i + 1} 标记位置`),
            L.polyline([[wgsLat, wgsLng], [st.markedLat, st.markedLng]], {
              color: '#ffd600', weight: 1.5, dashArray: '4,4', opacity: 0.8
            }).bindTooltip(`误差: ${fmtDist(st.error)}`)
          );
        });
        this._refLayer = L.layerGroup(layers).addTo(window.map);
      },

      clearRefLine() {
        if (this._refLayer && window.map) { window.map.removeLayer(this._refLayer); this._refLayer = null; }
      },

      clear() {
        this._cancelPick();
        this.clearRefLine();
        this.result = null;
        this.errorMsg = '';
        this.ep1Lat = ''; this.ep1Lng = '';
        this.ep2Lat = ''; this.ep2Lng = '';
        this.refLength = '';
        this.selectedPathIdx = '';
        this.stations = [newStation()];
      },

      copyResult() {
        if (!this.result) return;
        const r = this.result;
        const lines = [
          '链路精度对比结果',
          `起点偏差: ${fmtDist(r.startDev)}`,
          `终点偏差: ${fmtDist(r.endDev)}`,
          `显示路径长度: ${fmtDist(r.dispLen)}`,
          `参考正确长度: ${fmtDist(r.refLen)}`,
          `长度绝对误差: ${fmtDist(r.lenErr)}`,
          `长度相对误差: ${r.lenErrPct.toFixed(4)}%`,
          r.isReversed ? '（端点方向已自动反转匹配）' : ''
        ];
        this.stations.forEach((st, i) => {
          if (st.error != null) {
            const lat = parseFloat(st.lat), lng = parseFloat(st.lng);
            lines.push(`站点${i + 1}（${lat.toFixed(6)}, ${lng.toFixed(6)}）误差: ${fmtDist(st.error)}`);
          }
        });
        const text = lines.filter(Boolean).join('\n');
        navigator.clipboard.writeText(text).catch(() => {
          const ta = document.createElement('textarea');
          ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
        });
      },

      fmt: fmtDist,
      devColor(m) {
        if (m == null || isNaN(m)) return '#94a8bc';
        if (m < 10) return '#67c23a';
        if (m < 50) return '#e6a23c';
        return '#f56c6c';
      }
    },

    template: `
<div class="lcp-panel" :class="{ 'lcp-collapsed': collapsed }">
  <div class="lcp-header" @click="collapsed = !collapsed">
    <span class="lcp-title">🔍 链路精度对比</span>
    <span class="lcp-toggle">{{ collapsed ? '▼ 展开' : '▲ 收起' }}</span>
  </div>

  <div v-show="!collapsed" class="lcp-body">

    <!-- ① 参考数据输入 -->
    <div class="lcp-section-title">参考数据</div>
    <div class="lcp-row">
      <span class="lcp-label">坐标系</span>
      <div class="lcp-radio-group">
        <label><input type="radio" v-model="refCRS" value="WGS84"> WGS84</label>
        <label><input type="radio" v-model="refCRS" value="GCJ02"> GCJ-02</label>
        <label><input type="radio" v-model="refCRS" value="BD09"> BD-09</label>
      </div>
    </div>
    <div class="lcp-row">
      <span class="lcp-label">端点1</span>
      <input class="lcp-input" v-model="ep1Lat" placeholder="纬度" type="number" step="any">
      <input class="lcp-input" v-model="ep1Lng" placeholder="经度" type="number" step="any">
    </div>
    <div class="lcp-row">
      <span class="lcp-label">端点2</span>
      <input class="lcp-input" v-model="ep2Lat" placeholder="纬度" type="number" step="any">
      <input class="lcp-input" v-model="ep2Lng" placeholder="经度" type="number" step="any">
    </div>
    <div class="lcp-row">
      <span class="lcp-label">正确长度</span>
      <input class="lcp-input lcp-input-full" v-model="refLength" placeholder="总长度（米）" type="number" step="any">
    </div>
    <div class="lcp-row">
      <span class="lcp-label">对比路径</span>
      <select class="lcp-select" v-model="selectedPathIdx">
        <option value="" disabled>— 选择路径 —</option>
        <option v-for="opt in pathOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
      </select>
    </div>

    <!-- 操作按钮 -->
    <div class="lcp-row lcp-btn-row">
      <button class="lcp-btn lcp-btn-primary" @click="compare">开始对比</button>
      <button class="lcp-btn lcp-btn-secondary" @click="clear">清除</button>
    </div>
    <div v-if="errorMsg" class="lcp-error">{{ errorMsg }}</div>

    <!-- ② 端点 + 长度对比结果 -->
    <template v-if="result">
      <div class="lcp-section-title" style="margin-top:10px">端点 &amp; 长度误差</div>
      <div v-if="result.isReversed" class="lcp-notice">⚠ 端点方向已自动反转匹配</div>

      <div class="lcp-result-row">
        <span class="lcp-result-label">起点偏差</span>
        <span class="lcp-result-bar"><span class="lcp-bar-fill" :style="{ width: Math.min(result.startDev/500*100,100)+'%', background: devColor(result.startDev) }"></span></span>
        <span class="lcp-result-value" :style="{ color: devColor(result.startDev) }">{{ fmt(result.startDev) }}</span>
      </div>
      <div class="lcp-result-row">
        <span class="lcp-result-label">终点偏差</span>
        <span class="lcp-result-bar"><span class="lcp-bar-fill" :style="{ width: Math.min(result.endDev/500*100,100)+'%', background: devColor(result.endDev) }"></span></span>
        <span class="lcp-result-value" :style="{ color: devColor(result.endDev) }">{{ fmt(result.endDev) }}</span>
      </div>

      <div class="lcp-divider"></div>
      <div class="lcp-kv-row"><span>显示路径长度</span><span>{{ fmt(result.dispLen) }}</span></div>
      <div class="lcp-kv-row"><span>参考正确长度</span><span>{{ fmt(result.refLen) }}</span></div>
      <div class="lcp-kv-row lcp-kv-highlight" :style="{ color: devColor(result.lenErr) }">
        <span>长度误差</span><span>{{ fmt(result.lenErr) }}（{{ result.lenErrPct.toFixed(3) }}%）</span>
      </div>
      <div class="lcp-divider"></div>
      <div class="lcp-kv-row lcp-kv-small">
        <span>起点经度差</span>
        <span>{{ result.coordDiffLng >= 0 ? '+' : '' }}{{ result.coordDiffLng.toFixed(8) }}° ≈ {{ result.coordDiffLngM.toFixed(2) }} m</span>
      </div>
      <div class="lcp-kv-row lcp-kv-small">
        <span>起点纬度差</span>
        <span>{{ result.coordDiffLat >= 0 ? '+' : '' }}{{ result.coordDiffLat.toFixed(8) }}° ≈ {{ result.coordDiffLatM.toFixed(2) }} m</span>
      </div>

      <div class="lcp-row lcp-btn-row" style="margin-top:10px">
        <button class="lcp-btn lcp-btn-green" @click="showRefLine">地图标注</button>
        <button class="lcp-btn lcp-btn-secondary" @click="copyResult">复制结果</button>
      </div>
    </template>

    <!-- ③ 中间站点 -->
    <div class="lcp-section-title" style="margin-top:12px">
      中间站点对比
      <button class="lcp-btn-add" @click="addStation">+ 添加</button>
    </div>
    <div v-for="(st, i) in stations" :key="i" class="lcp-station-block">
      <!-- 站点标题行 -->
      <div class="lcp-station-header">
        <span class="lcp-station-label">站点 {{ i + 1 }}</span>
        <button v-if="stations.length > 1" class="lcp-btn-remove" @click="removeStation(i)">删除</button>
      </div>

      <!-- 正确经纬度输入 -->
      <div class="lcp-row" style="margin-bottom:4px">
        <span class="lcp-label" style="width:72px">正确位置</span>
        <input class="lcp-input" v-model="st.lat" placeholder="纬度" type="number" step="any"
               @change="calcStationError(i)">
        <input class="lcp-input" v-model="st.lng" placeholder="经度" type="number" step="any"
               @change="calcStationError(i)">
      </div>

      <!-- 地图标记按钮 -->
      <div class="lcp-row" style="margin-bottom:4px">
        <button class="lcp-btn-pick"
                :class="{ 'lcp-btn-pick-active': pickingIdx === i }"
                @click="startPick(i)">
          {{ pickingIdx === i ? '🎯 点击地图...' : (st.markedLat != null ? '↻ 重新标记' : '📍 在地图标记') }}
        </button>
        <button v-if="pickingIdx === i" class="lcp-btn-cancel-pick" @click="_cancelPick()">✕ 取消</button>
      </div>

      <!-- 已标记坐标 -->
      <div v-if="st.markedLat != null" class="lcp-station-marked">
        已标记：{{ st.markedLat.toFixed(6) }}, {{ st.markedLng.toFixed(6) }}
      </div>

      <!-- 误差结果 -->
      <div v-if="st.error != null" class="lcp-result-row" style="margin-top:4px">
        <span class="lcp-result-label">位置误差</span>
        <span class="lcp-result-bar">
          <span class="lcp-bar-fill"
                :style="{ width: Math.min(st.error/500*100,100)+'%', background: devColor(st.error) }">
          </span>
        </span>
        <span class="lcp-result-value" :style="{ color: devColor(st.error) }">{{ fmt(st.error) }}</span>
      </div>
    </div>

  </div>
</div>
    `
  };

  // ============================================================
  // 样式
  // ============================================================
  const style = document.createElement('style');
  style.textContent = `
.lcp-panel {
  position: absolute; top: 60px; right: 10px; width: 340px;
  background: rgba(20,28,40,0.95); border: 1px solid rgba(100,180,255,0.25);
  border-radius: 8px; color: #c8d8e8; font-size: 13px; z-index: 1500;
  box-shadow: 0 4px 20px rgba(0,0,0,0.5); user-select: none;
  max-height: calc(100% - 80px); overflow-y: auto;
}
.lcp-header {
  display: flex; justify-content: space-between; align-items: center;
  padding: 10px 14px; cursor: pointer;
  border-bottom: 1px solid rgba(100,180,255,0.15);
  background: rgba(30,50,80,0.6); border-radius: 8px 8px 0 0;
  position: sticky; top: 0; z-index: 1;
}
.lcp-panel.lcp-collapsed .lcp-header { border-radius: 8px; }
.lcp-title { font-weight: 600; font-size: 14px; }
.lcp-toggle { font-size: 11px; color: #7ab8e8; }
.lcp-body { padding: 12px 14px; }
.lcp-section-title {
  font-size: 11px; color: #7ab8e8; letter-spacing: 1px;
  margin-bottom: 8px; padding-bottom: 4px;
  border-bottom: 1px solid rgba(100,180,255,0.12);
  display: flex; justify-content: space-between; align-items: center;
}
.lcp-row { display: flex; align-items: center; gap: 6px; margin-bottom: 7px; }
.lcp-label { width: 62px; flex-shrink: 0; font-size: 12px; color: #94a8bc; }
.lcp-input {
  flex: 1; background: rgba(255,255,255,0.07);
  border: 1px solid rgba(100,180,255,0.2); border-radius: 4px;
  color: #dde8f2; padding: 4px 6px; font-size: 12px; outline: none; min-width: 0;
}
.lcp-input:focus { border-color: rgba(100,180,255,0.5); }
.lcp-input-full { flex: 2; }
.lcp-select {
  flex: 1; background: rgba(255,255,255,0.07);
  border: 1px solid rgba(100,180,255,0.2); border-radius: 4px;
  color: #dde8f2; padding: 4px 6px; font-size: 12px; outline: none;
}
.lcp-radio-group { display: flex; gap: 10px; font-size: 12px; }
.lcp-radio-group label { display: flex; align-items: center; gap: 3px; cursor: pointer; }
.lcp-btn-row { justify-content: flex-end; gap: 8px; }
.lcp-btn {
  padding: 5px 14px; border: none; border-radius: 4px;
  font-size: 12px; cursor: pointer; font-weight: 500;
}
.lcp-btn-primary  { background: #3a7bd5; color: #fff; }
.lcp-btn-primary:hover { background: #4a8be5; }
.lcp-btn-secondary { background: rgba(255,255,255,0.1); color: #c8d8e8; }
.lcp-btn-secondary:hover { background: rgba(255,255,255,0.18); }
.lcp-btn-green { background: #1a7a4a; color: #a0f0c0; }
.lcp-btn-green:hover { background: #2a9a5a; }
.lcp-btn-add {
  padding: 2px 8px; border: 1px solid rgba(100,180,255,0.3);
  border-radius: 3px; background: transparent; color: #7ab8e8;
  font-size: 11px; cursor: pointer;
}
.lcp-btn-add:hover { background: rgba(100,180,255,0.1); }
.lcp-btn-remove {
  padding: 1px 6px; border: 1px solid rgba(246,90,90,0.3);
  border-radius: 3px; background: transparent; color: #f56c6c;
  font-size: 11px; cursor: pointer;
}
.lcp-btn-pick {
  padding: 4px 12px;
  border: 1px solid rgba(100,180,255,0.3); border-radius: 4px;
  background: rgba(58,123,213,0.15); color: #7ab8e8;
  font-size: 12px; cursor: pointer; transition: all 0.2s;
}
.lcp-btn-pick:hover { background: rgba(58,123,213,0.3); }
.lcp-btn-pick-active {
  background: rgba(255,165,0,0.2) !important;
  border-color: rgba(255,165,0,0.5) !important;
  color: #ffa500 !important;
  animation: lcp-blink 1s infinite;
}
@keyframes lcp-blink {
  0%, 100% { opacity: 1; }
  50%       { opacity: 0.5; }
}
.lcp-station-block {
  background: rgba(255,255,255,0.04); border: 1px solid rgba(100,180,255,0.12);
  border-radius: 5px; padding: 8px 10px; margin-bottom: 8px;
}
.lcp-station-header {
  display: flex; justify-content: space-between; align-items: center;
  margin-bottom: 6px; font-size: 12px; color: #7ab8e8;
}
.lcp-station-label { font-weight: 600; }
.lcp-btn-cancel-pick {
  padding: 4px 8px; border: 1px solid rgba(246,90,90,0.4);
  border-radius: 4px; background: rgba(246,90,90,0.1); color: #f56c6c;
  font-size: 12px; cursor: pointer;
}
.lcp-btn-cancel-pick:hover { background: rgba(246,90,90,0.2); }
.lcp-station-marked {
  font-size: 11px; color: #a0c8e8; padding: 2px 0 4px 0;
}
.lcp-error { color: #f56c6c; font-size: 12px; margin-top: 4px; }
.lcp-notice { background: rgba(230,162,60,0.12); color: #e6a23c; border-radius: 4px; padding: 5px 8px; font-size: 12px; margin-bottom: 8px; }
.lcp-result-row { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.lcp-result-label { width: 60px; flex-shrink: 0; font-size: 12px; color: #94a8bc; }
.lcp-result-bar { flex: 1; height: 6px; background: rgba(255,255,255,0.08); border-radius: 3px; overflow: hidden; }
.lcp-bar-fill { display: block; height: 100%; border-radius: 3px; transition: width 0.3s; }
.lcp-result-value { width: 80px; text-align: right; font-size: 12px; font-weight: 600; }
.lcp-divider { border-top: 1px solid rgba(100,180,255,0.12); margin: 8px 0; }
.lcp-kv-row { display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 5px; color: #c8d8e8; }
.lcp-kv-highlight { font-weight: 600; }
.lcp-kv-small { font-size: 11px; color: #8a9db0; }
  `;
  document.head.appendChild(style);

  if (typeof window !== 'undefined') window.LinkComparisonPanel = LinkComparisonPanel;
  if (typeof module !== 'undefined' && module.exports) module.exports = LinkComparisonPanel;

})();
