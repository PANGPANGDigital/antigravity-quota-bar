/**
 * Part 55: Standalone Sidebar Model Quota Bar, Dual-Source Sync & Floating Style Popover
 * Pure helpers have zero DOM dependencies so unit tests can evaluate this file directly.
 */
  const AGQ_QUOTA_STYLES = ['segments', 'bar', 'rings', 'gauge', 'dots', 'compact'];
  const AGQ_QUOTA_OTHER_STYLES = ['lines', 'text', 'segments', 'rings', 'rows', 'hidden'];
  const AGQ_QUOTA_SOURCES = ['hybrid', 'usage-monitor', 'native'];

  function normalizeQuotaStyle(raw) {
    const s = String(raw || '').trim().toLowerCase();
    return AGQ_QUOTA_STYLES.includes(s) ? s : 'segments';
  }

  function normalizeQuotaOtherStyle(raw) {
    const s = String(raw || '').trim().toLowerCase();
    return AGQ_QUOTA_OTHER_STYLES.includes(s) ? s : 'lines';
  }

  function normalizeQuotaSource(raw) {
    const s = String(raw || '').trim().toLowerCase();
    return AGQ_QUOTA_SOURCES.includes(s) ? s : 'hybrid';
  }

  function normalizeQuotaLanguage(raw) {
    return String(raw || '').trim().toLowerCase() === 'en' ? 'en' : 'zh';
  }

  function parseQuotaResetMs(resetTime) {
    if (!resetTime) return null;
    if (typeof resetTime === 'string' || typeof resetTime === 'number') {
      const ms = typeof resetTime === 'number' ? resetTime : Date.parse(resetTime);
      return Number.isFinite(ms) && ms > 0 ? ms : null;
    }
    if (typeof resetTime !== 'object') return null;
    const rawSec = resetTime.seconds;
    if (rawSec === undefined || rawSec === null || rawSec === '') return null;
    const sec = Number(rawSec);
    if (!Number.isFinite(sec) || sec <= 0) return null;
    const nanos = Number(resetTime.nanos || 0);
    const ms = sec * 1000 + (Number.isFinite(nanos) ? Math.floor(nanos / 1e6) : 0);
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }

  function formatShortPoolLabel(displayName) {
    const raw = String(displayName || '').trim();
    if (!raw) return 'Quota';
    if (/^gemini(?:\s+models?)?$/i.test(raw)) return 'Gemini';
    if (/claude/i.test(raw) && /gpt/i.test(raw)) return 'Claude·GPT';
    const cleaned = raw
      .replace(/\s+models?$/i, '')
      .replace(/\s*(?:and|&|\/)\s*/gi, '·')
      .replace(/\s+/g, ' ')
      .trim();
    return cleaned.length > 18 ? cleaned.slice(0, 17) + '…' : cleaned || raw;
  }

  function extractGroupModelNames(description) {
    const desc = String(description || '');
    const m = desc.match(/models\s+within\s+this\s+group\s*:\s*([^\n]+)/i);
    if (!m || !m[1]) return [];
    return m[1]
      .replace(/\.\s*$/, '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function parseQuotaBucket(rawBucket) {
    if (!rawBucket || typeof rawBucket !== 'object') return null;
    const win = String(rawBucket.window || '').trim().toLowerCase();
    if (win !== '5h' && win !== 'weekly') return null;
    const rem = rawBucket.remaining;
    if (!rem || rem.case !== 'remainingFraction') return null;
    const frac = Number(rem.value);
    if (!Number.isFinite(frac)) return null;
    const clampedFrac = Math.max(0, Math.min(1, frac));
    const bucket = {
      window: win,
      remainingFraction: clampedFrac,
      pct: Math.round(clampedFrac * 100),
      resetMs: parseQuotaResetMs(rawBucket.resetTime)
    };
    if (rawBucket.disabled === true) {
      bucket.disabled = true;
      const reason = String(rawBucket.description || '').trim();
      if (reason) bucket.disabledReason = reason;
    }
    return bucket;
  }

  function parseQuotaSummary(rawResponse) {
    if (!rawResponse || typeof rawResponse !== 'object') return [];
    const inner =
      rawResponse.response && typeof rawResponse.response === 'object' ? rawResponse.response : rawResponse;
    const rawGroups = Array.isArray(inner.groups) ? inner.groups : [];
    const groups = [];
    for (let i = 0; i < rawGroups.length; i++) {
      const g = rawGroups[i];
      if (!g || typeof g !== 'object') continue;
      const rawBuckets = Array.isArray(g.buckets) ? g.buckets : [];
      let fiveHour = null;
      let weekly = null;
      for (let j = 0; j < rawBuckets.length; j++) {
        const parsed = parseQuotaBucket(rawBuckets[j]);
        if (!parsed) continue;
        if (parsed.window === '5h' && (!fiveHour || (fiveHour.disabled && !parsed.disabled))) fiveHour = parsed;
        if (parsed.window === 'weekly' && (!weekly || (weekly.disabled && !parsed.disabled))) weekly = parsed;
      }
      if (!fiveHour && !weekly) continue;
      const displayName = String(g.displayName || '').trim();
      const description = String(g.description || '').trim();
      groups.push({
        displayName,
        shortLabel: formatShortPoolLabel(displayName),
        description,
        models: extractGroupModelNames(description),
        fiveHour,
        weekly
      });
    }
    return groups;
  }

  function parseUsageMonitorSnapshot(rawSnap) {
    if (!rawSnap || typeof rawSnap !== 'object') return null;
    if (Array.isArray(rawSnap.groups) && rawSnap.groups.length > 0) {
      return {
        groups: rawSnap.groups,
        fetchedAtMs: Number(rawSnap.fetchedAtMs || rawSnap.updatedAtMs || 0) || 0,
        isStale: Boolean(rawSnap.isStale),
        source: 'usage-monitor'
      };
    }
    const quotas = rawSnap.quotas && typeof rawSnap.quotas === 'object' ? rawSnap.quotas : null;
    if (!quotas) return null;
    const rawPools =
      Array.isArray(quotas.pools) && quotas.pools.length > 0
        ? quotas.pools
        : quotas.activePool && typeof quotas.activePool === 'object'
        ? [quotas.activePool]
        : [];
    const groups = [];
    for (let i = 0; i < rawPools.length; i++) {
      const p = rawPools[i];
      if (!p || typeof p !== 'object') continue;
      const toFrac = (f, pct) => {
        if (f !== undefined && f !== null && Number.isFinite(Number(f))) return Math.max(0, Math.min(1, Number(f)));
        if (pct !== undefined && pct !== null && Number.isFinite(Number(pct))) return Math.max(0, Math.min(1, Number(pct) / 100));
        return null;
      };
      const f5 = p.has5h === false ? null : toFrac(p.remainingFraction, p.remainingPct);
      const fw = p.hasWeekly === false ? null : toFrac(p.weeklyRemainingFraction, p.weeklyRemainingPct);
      const fiveHour =
        f5 !== null
          ? {
              window: '5h',
              remainingFraction: f5,
              pct: Math.round(f5 * 100),
              resetMs: parseQuotaResetMs(p.resetTime),
              ...(p.fiveHourDisabled === true ? { disabled: true } : {})
            }
          : null;
      const weekly =
        fw !== null
          ? {
              window: 'weekly',
              remainingFraction: fw,
              pct: Math.round(fw * 100),
              resetMs: parseQuotaResetMs(p.weeklyResetTime),
              ...(p.weeklyDisabled === true ? { disabled: true } : {})
            }
          : null;
      if (!fiveHour && !weekly) continue;
      const displayName = String(p.poolLabel || p.poolKey || p.family || '').trim();
      groups.push({
        displayName,
        shortLabel: formatShortPoolLabel(displayName),
        description: '',
        models: Array.isArray(p.models) ? p.models.map((m) => String(m || '').trim()).filter(Boolean) : [],
        fiveHour,
        weekly
      });
    }
    if (groups.length === 0) return null;
    const meta = quotas.meta && typeof quotas.meta === 'object' ? quotas.meta : {};
    return {
      groups,
      fetchedAtMs: Number(meta.fetchedAtMs || rawSnap.updatedAtMs || 0) || 0,
      isStale: Boolean(meta.isStale),
      source: 'usage-monitor'
    };
  }

  function selectDualSourceQuota({
    mode = 'hybrid',
    usageMonitor = null,
    native = null,
    nowMs = Date.now(),
    staleAfterMs = 120000
  } = {}) {
    const srcMode = normalizeQuotaSource(mode);
    const hasUm = Boolean(usageMonitor && Array.isArray(usageMonitor.groups) && usageMonitor.groups.length > 0);
    const hasNat = Boolean(native && Array.isArray(native.groups) && native.groups.length > 0);

    if (srcMode === 'usage-monitor') {
      return hasUm ? { ...usageMonitor, activeSource: 'usage-monitor' } : null;
    }
    if (srcMode === 'native') {
      return hasNat ? { ...native, activeSource: 'native' } : null;
    }

    // hybrid: pick whichever valid source is fresher, preferring usage-monitor on ties if fresh
    if (hasUm && hasNat) {
      const umAt = Number(usageMonitor.fetchedAtMs || 0);
      const natAt = Number(native.fetchedAtMs || 0);
      const umFresh = !usageMonitor.isStale && umAt > 0 && nowMs - umAt <= staleAfterMs;
      if (natAt > umAt && (native.manual || !umFresh || natAt - umAt > 5000)) {
        return { ...native, activeSource: 'native' };
      }
      if (umFresh || umAt >= natAt) {
        return { ...usageMonitor, activeSource: 'usage-monitor' };
      }
      return { ...native, activeSource: 'native' };
    }
    if (hasUm) return { ...usageMonitor, activeSource: 'usage-monitor' };
    if (hasNat) return { ...native, activeSource: 'native' };
    return null;
  }

  function quotaModelMatchKey(label) {
    if (typeof normalizeModelMatchKey === 'function') {
      return normalizeModelMatchKey(label);
    }
    return String(label || '')
      .toLowerCase()
      .replace(/\(\s*extra[\s_-]*high\s*\)|\bextra[\s_-]*high\b/g, 'extrahigh')
      .replace(/\(\s*x[\s_-]*high\s*\)|\bx[\s_-]*high\b/g, 'extrahigh')
      .replace(/[^a-z0-9]+/g, '');
  }

  function stripQuotaEffortSuffix(label) {
    return String(label || '')
      .replace(
        /(?:\s*[（(]?\s*(?:extra[\s_-]*high|x[\s_-]*high|minimal|low|medium|high|max|thinking)\s*[）)]?\s*)+$/i,
        ''
      )
      .trim();
  }

  function scoreQuotaModelMatch(modelKey, modelBaseKey, rawModelTokens, itemName) {
    const itemKey = quotaModelMatchKey(itemName);
    if (!modelKey || !itemKey) return 0;
    if (modelKey === itemKey || (modelBaseKey && modelBaseKey === itemKey)) return 1000 + itemKey.length;
    if (
      modelKey.startsWith(itemKey) ||
      itemKey.startsWith(modelKey) ||
      (modelBaseKey && (modelBaseKey.startsWith(itemKey) || itemKey.startsWith(modelBaseKey)))
    ) {
      return 700 + Math.min((modelBaseKey || modelKey).length, itemKey.length);
    }
    if (
      modelKey.includes(itemKey) ||
      itemKey.includes(modelKey) ||
      (modelBaseKey && (modelBaseKey.includes(itemKey) || itemKey.includes(modelBaseKey)))
    ) {
      return 400 + Math.min((modelBaseKey || modelKey).length, itemKey.length);
    }
    const itemTokens = String(itemName || '').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t && t.length >= 2);
    if (rawModelTokens.length > 0 && itemTokens.length > 0) {
      let overlap = 0;
      for (let i = 0; i < rawModelTokens.length; i++) {
        if (itemTokens.includes(rawModelTokens[i])) overlap++;
      }
      if (overlap >= 2) return 150 * overlap;
    }
    return 0;
  }

  const GENERIC_QUOTA_POOL_WORDS = new Set([
    'gemini', 'claude', 'gpt', 'openai', 'anthropic', 'google', 'model', 'models',
    'pool', 'quota', 'group', 'and', 'or', 'other', 'others', 'all', 'default', 'general', 'experimental', 'third', 'party', '3p'
  ]);

  function extractQuotaDisplayNameCandidate(displayName) {
    const cleaned = String(displayName || '').trim().replace(/\s+models?$/i, '').trim();
    if (!cleaned) return '';
    const tokens = cleaned.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    if (tokens.length === 0 || !tokens.some((t) => !GENERIC_QUOTA_POOL_WORDS.has(t))) return '';
    return cleaned;
  }

  function matchActiveQuotaGroupIndex(groups, modelLabel) {
    if (!Array.isArray(groups) || groups.length === 0) return -1;
    const rawLabel = String(modelLabel || '').trim();
    if (!rawLabel) return 0;

    const modelKey = quotaModelMatchKey(rawLabel);
    const modelBaseKey = quotaModelMatchKey(stripQuotaEffortSuffix(rawLabel));
    const rawModelTokens = stripQuotaEffortSuffix(rawLabel)
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t && t.length >= 2);

    let bestIdx = -1;
    let bestScore = 0;
    let bestFromModels = false;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      const models = Array.isArray(g.models) ? g.models : extractGroupModelNames(g.description);
      let modelBest = 0;
      for (let j = 0; j < models.length; j++) {
        const sc = scoreQuotaModelMatch(modelKey, modelBaseKey, rawModelTokens, models[j]);
        if (sc > modelBest) modelBest = sc;
      }
      const nameCandidate = extractQuotaDisplayNameCandidate(g.displayName);
      const nameScore = nameCandidate
        ? scoreQuotaModelMatch(modelKey, modelBaseKey, rawModelTokens, nameCandidate)
        : 0;
      const groupBest = modelBest >= nameScore ? modelBest : nameScore;
      const groupFromModels = modelBest >= nameScore && modelBest > 0;
      if (groupBest > bestScore || (groupBest > 0 && groupBest === bestScore && groupFromModels && !bestFromModels)) {
        bestScore = groupBest;
        bestFromModels = groupFromModels;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) return bestIdx;

    const geminiIdx = groups.findIndex((g) => /gemini/i.test(g.displayName || ''));
    const nonGeminiIdx = groups.findIndex((g) => !/gemini/i.test(g.displayName || ''));
    if (/\b(?:claude|gpt)\b/i.test(rawLabel)) return nonGeminiIdx >= 0 ? nonGeminiIdx : 0;
    if (/gemini|orchestrator/i.test(rawLabel)) return geminiIdx >= 0 ? geminiIdx : 0;
    return nonGeminiIdx >= 0 ? nonGeminiIdx : 0;
  }

  function classifyQuotaLevel(pct) {
    const p = Number(pct);
    if (!Number.isFinite(p)) return 'ok';
    if (p <= 10) return 'crit';
    if (p <= 30) return 'low';
    return 'ok';
  }

  function computeQuotaSegments(pct) {
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    const out = [];
    for (let i = 0; i < 5; i++) {
      const w = Math.max(0, Math.min(1, (clamped - i * 20) / 20)) * 100;
      out.push(Math.round(w * 100) / 100);
    }
    return out;
  }

  function computeQuotaDotLevels(pct, count = 10) {
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    const step = 100 / count;
    const out = [];
    for (let i = 0; i < count; i++) {
      const rem = clamped - i * step;
      if (rem >= step * 0.75) out.push('full');
      else if (rem > 0) out.push('part');
      else out.push('empty');
    }
    return out;
  }

  function formatQuotaResetDetail(resetMs, remainingFraction, isZh, nowMs = Date.now()) {
    const frac = Number(remainingFraction);
    if (Number.isFinite(frac) && frac >= 0.9999) return '—';
    if (!Number.isFinite(resetMs) || resetMs <= 0) return '—';
    const diffMs = resetMs - nowMs;
    if (diffMs <= 0) return '—';
    const totalMinutes = Math.floor(diffMs / 60000);
    if (totalMinutes < 24 * 60) {
      const mins = Math.max(1, totalMinutes);
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      if (isZh) {
        if (h > 0 && m > 0) return h + ' 小时 ' + m + ' 分后';
        if (h > 0) return h + ' 小时后';
        return m + ' 分钟后';
      }
      if (h > 0 && m > 0) return 'in ' + h + 'h ' + m + 'm';
      if (h > 0) return 'in ' + h + 'h';
      return 'in ' + m + 'm';
    }
    const d = new Date(resetMs);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    if (diffMs < 7 * 24 * 3600 * 1000) {
      const zhDays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
      const enDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      return (isZh ? zhDays : enDays)[d.getDay()] + ' ' + hh + ':' + mm;
    }
    return d.getMonth() + 1 + '/' + d.getDate() + ' ' + hh + ':' + mm;
  }

  function formatQuotaCountdownLabel(bucket, isZh, nowMs = Date.now(), compact = false) {
    if (!bucket) return '';
    const frac = Number(bucket.remainingFraction);
    if (Number.isFinite(frac) && frac >= 0.9999) return isZh ? '满额' : 'Full';
    if (!Number.isFinite(bucket.resetMs) || bucket.resetMs <= 0) return '—';
    const diffMs = bucket.resetMs - nowMs;
    if (diffMs <= 0) return '—';
    const totalMinutes = Math.floor(diffMs / 60000);
    if (totalMinutes < 24 * 60) {
      const mins = Math.max(1, totalMinutes);
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      const hhmm = h + ':' + String(m).padStart(2, '0');
      if (compact) return isZh ? hhmm + ' 后' : hhmm;
      return isZh ? hhmm + ' 后重置' : 'resets ' + hhmm;
    }
    const detail = formatQuotaResetDetail(bucket.resetMs, bucket.remainingFraction, isZh, nowMs);
    if (detail === '—') return '—';
    if (compact) return detail;
    return isZh ? detail + ' 重置' : 'resets ' + detail;
  }

  function formatQuotaModelShort(modelLabel) {
    let s = typeof cleanModelLabel === 'function' ? cleanModelLabel(modelLabel) : String(modelLabel || '').trim();
    if (!s) return '';
    s = s.replace(/\.\s+[\s\S]*$/, '').replace(/[。，,]\s*[\s\S]*$/, '').trim();
    let isOrchestrator = false;
    if (/^orchestrator\b/i.test(s)) {
      const rest = s.replace(/^orchestrator\b/i, '').trim();
      if (rest) {
        isOrchestrator = true;
        const parenOnly = rest.match(/^[（(]\s*([^）)]+?)\s*[）)]$/);
        s = parenOnly ? parenOnly[1].trim() : rest;
      }
    }
    s = s.replace(/\s*[（(][^）)]*[）)]\s*$/g, '').trim();
    s = s.replace(/^(?:claude|gemini|gpt)\s+/i, '').trim();
    s = stripQuotaEffortSuffix(s) || s;
    if (isOrchestrator && s) s = 'Orch·' + s;
    return s.length > 18 ? s.slice(0, 17) + '…' : s;
  }

  function hasExpiredQuotaBucket(groups, nowMs = Date.now()) {
    if (!Array.isArray(groups) || groups.length === 0) return false;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (!g || typeof g !== 'object') continue;
      for (const b of [g.fiveHour, g.weekly]) {
        if (!b || typeof b !== 'object' || b.disabled) continue;
        const frac = Number(b.remainingFraction);
        if (Number.isFinite(frac) && frac >= 0.9999) continue;
        if (Number.isFinite(b.resetMs) && b.resetMs > 0 && nowMs >= b.resetMs) return true;
      }
    }
    return false;
  }

  function cleanupQuotaDom() {
    try {
      document.getElementById('agq-quota')?.remove();
      document.getElementById('agq-quota-popover')?.remove();
    } catch {}
  }

  function mountQuotaUi() {
    if (typeof document === 'undefined' || !document.body) return;
    if (typeof boot === 'undefined' || !boot || boot.enabled === false) {
      cleanupQuotaDom();
      return;
    }

    (function initQuotaUi() {
      const FETCH_INTERVAL_MS = 60000;
      const TICK_INTERVAL_MS = 30000;
      const FORCE_COOLDOWN_MS = 30000;
      const CLICK_FORCE_COOLDOWN_MS = 4000;
      const STALE_AFTER_MS = 120000;

      let currentStyle = normalizeQuotaStyle(boot.quotaStyle || 'segments');
      let otherStyle = normalizeQuotaOtherStyle(boot.quotaOtherStyle || 'lines');
      let quotaSource = normalizeQuotaSource(boot.quotaSource || 'hybrid');
      let language = normalizeQuotaLanguage(boot.language || 'zh');

      let disposed = false;
      let cachedService = null;
      let tappedService = null;
      let tappedOriginal = null;
      let tappedWrapper = null;
      let tappedHadOwnProp = false;
      let internalFetchDepth = 0;
      let fetchInFlight = false;
      let lastFetchAt = 0;
      let lastForceFetchAt = 0;
      let lastModelLabel = '';
      let popoverOpen = false;
      let reqCounter = 0;
      let updateState = { checking: false, applying: false, checked: null, msg: '' };

      let usageMonitorState = parseUsageMonitorSnapshot(boot.initialUsageMonitorSnapshot);
      let nativeState = null;
      let activeSnapshot = selectDualSourceQuota({
        mode: quotaSource,
        usageMonitor: usageMonitorState,
        native: nativeState
      });

      let fetchTimer = null;
      let tickTimer = null;
      let obsTimer = null;
      let clickCheckTimer = null;

      window.__agq_quota_status = () => ({
        mounted: Boolean(document.getElementById('agq-quota')),
        popoverOpen,
        style: currentStyle,
        otherStyle,
        source: quotaSource,
        language,
        activeSource: activeSnapshot ? activeSnapshot.activeSource : null,
        groupCount: activeSnapshot && Array.isArray(activeSnapshot.groups) ? activeSnapshot.groups.length : 0,
        fetchedAtMs: activeSnapshot ? activeSnapshot.fetchedAtMs : 0
      });

      function escHtml(s) {
        return String(s || '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
      }

      function isZhUi() {
        return language !== 'en';
      }

      function persistConfigPatch(patch) {
        try {
          if (typeof window.__agqUpdateConfig === 'function') {
            reqCounter += 1;
            window.__agqUpdateConfig(JSON.stringify({ reqId: 'q-' + reqCounter, patch }));
          }
        } catch {}
      }

      function untapCloudCodeService() {
        if (tappedService && tappedOriginal && tappedWrapper) {
          try {
            if (tappedService.retrieveUserQuotaSummary === tappedWrapper) {
              if (tappedHadOwnProp) tappedService.retrieveUserQuotaSummary = tappedOriginal;
              else delete tappedService.retrieveUserQuotaSummary;
            }
          } catch {}
        }
        tappedService = null;
        tappedOriginal = null;
        tappedWrapper = null;
        tappedHadOwnProp = false;
      }

      function tapCloudCodeService(svc) {
        if (!svc || typeof svc.retrieveUserQuotaSummary !== 'function') return;
        if (svc === tappedService && svc.retrieveUserQuotaSummary === tappedWrapper) return;
        untapCloudCodeService();
        const hadOwnProp = Object.prototype.hasOwnProperty.call(svc, 'retrieveUserQuotaSummary');
        const desc = hadOwnProp ? Object.getOwnPropertyDescriptor(svc, 'retrieveUserQuotaSummary') : null;
        if (desc && (!desc.writable || !desc.configurable)) return;
        if (!hadOwnProp && !Object.isExtensible(svc)) return;
        const orig = svc.retrieveUserQuotaSummary;
        const wrapper = function agqTappedRetrieve(forceRefresh) {
          const p = orig.apply(this, arguments);
          if (!disposed && internalFetchDepth === 0 && p && typeof p.then === 'function') {
            p.then(
              (res) => {
                if (disposed) return;
                const now = Date.now();
                if (forceRefresh === true) lastForceFetchAt = now;
                applyNativeResponse(res, now, { manual: forceRefresh === true });
              },
              () => {}
            );
          }
          return p;
        };
        try {
          svc.retrieveUserQuotaSummary = wrapper;
          tappedService = svc;
          tappedOriginal = orig;
          tappedWrapper = wrapper;
          tappedHadOwnProp = hadOwnProp;
        } catch {}
      }

      function findCloudCodeService() {
        if (cachedService && typeof cachedService.retrieveUserQuotaSummary === 'function') {
          tapCloudCodeService(cachedService);
          return cachedService;
        }
        try {
          const els = document.querySelectorAll('body *');
          const limit = Math.min(els.length, 300);
          for (let n = 0; n < limit; n++) {
            const el = els[n];
            if (!el) continue;
            const fk = Object.keys(el).find(
              (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')
            );
            if (!fk) continue;
            let f = el[fk];
            for (let i = 0; f && i < 120; i++, f = f.return) {
              const v = f.memoizedProps && f.memoizedProps.value;
              const svc = v && v.core && v.core.cloudCodeService;
              if (svc && typeof svc.retrieveUserQuotaSummary === 'function') {
                cachedService = svc;
                tapCloudCodeService(svc);
                return svc;
              }
            }
          }
        } catch {}
        return null;
      }

      function readCurrentModelLabel() {
        try {
          return typeof getSelectedModelLabel === 'function' ? getSelectedModelLabel() || '' : '';
        } catch {
          return '';
        }
      }

      /* ---------------- primitive builders ---------------- */
      function wl(label) {
        return '<span class="agq-wl">' + escHtml(label) + '</span>';
      }

      function buildFiveSegBarHtml(pct, level) {
        const segs = computeQuotaSegments(pct);
        let html = '';
        for (let i = 0; i < segs.length; i++) {
          html += '<span class="agq-seg"><span class="agq-seg-fill" style="width:' + segs[i] + '%"></span></span>';
        }
        return '<div class="agq-bar" data-level="' + level + '">' + html + '</div>';
      }

      function buildContinuousBarHtml(pct, level, extraClass = '') {
        const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
        return (
          '<div class="agq-cbar' + (extraClass ? ' ' + extraClass : '') + '" data-level="' + level + '">' +
          '<span class="agq-cbar-fill" style="width:' + clamped + '%"></span></div>'
        );
      }

      function buildDotMatrixHtml(pct, level) {
        const dots = computeQuotaDotLevels(pct, 20);
        let html = '';
        for (let i = 0; i < dots.length; i++) {
          html += '<span class="agq-dot" data-state="' + (dots[i] === 'empty' ? 'empty' : 'full') + '"></span>';
        }
        return '<div class="agq-dots" data-level="' + level + '">' + html + '</div>';
      }

      function buildCompactTicksHtml(pct, level) {
        const segs = computeQuotaSegments(pct);
        let html = '';
        for (let i = 0; i < segs.length; i++) {
          html += '<span class="agq-vtick"><span class="agq-vtick-fill" style="width:' + segs[i] + '%"></span></span>';
        }
        return '<span class="agq-vticks" data-level="' + level + '">' + html + '</span>';
      }

      function buildMiniSegHtml(pct, level) {
        const segs = computeQuotaSegments(pct);
        let html = '';
        for (let i = 0; i < segs.length; i++) {
          html += '<span class="agq-ms"><span style="width:' + segs[i] + '%"></span></span>';
        }
        return '<span class="agq-mseg" data-level="' + level + '">' + html + '</span>';
      }

      function buildRingSvgHtml(pct, level, size = 24) {
        const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
        return (
          '<svg class="agq-ring-svg" data-level="' + level + '" width="' + size + '" height="' + size + '" viewBox="0 0 36 36" aria-hidden="true">' +
          '<circle class="agq-ring-track" cx="18" cy="18" r="14.5"/>' +
          (clamped > 0 ? '<circle class="agq-ring-arc" cx="18" cy="18" r="14.5" pathLength="100" stroke-dasharray="' + clamped + ' 100"/>' : '') +
          '</svg>'
        );
      }

      function buildGaugeSvgHtml(pct, level) {
        const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
        return (
          '<svg class="agq-gauge-svg" data-level="' + level + '" width="56" height="30" viewBox="0 0 56 30" aria-hidden="true">' +
          '<path class="agq-gauge-track" d="M4 27 A24 24 0 0 1 52 27"/>' +
          (clamped > 0 ? '<path class="agq-gauge-arc" pathLength="100" stroke-dasharray="' + clamped + ' 100" d="M4 27 A24 24 0 0 1 52 27"/>' : '') +
          '</svg>'
        );
      }

      function windowEntries(group) {
        const out = [];
        if (group.fiveHour) out.push({ label: '5h', b: group.fiveHour });
        if (group.weekly) out.push({ label: '7d', b: group.weekly });
        return out;
      }

      function bucketLevel(b) {
        return b && b.disabled ? 'disabled' : classifyQuotaLevel(b && b.pct);
      }

      function bucketDisabledAttr(b, isZh) {
        if (!b || !b.disabled) return '';
        const tip = isZh ? '周限额已耗尽，当前窗口暂不生效' : b.disabledReason || 'Paused while weekly limit is reached';
        return ' data-disabled="true" title="' + escHtml(tip) + '"';
      }

      function buildActiveHeaderHtml(group, modelLabel, isZh) {
        const entries = windowEntries(group);
        const activeEntries = entries.filter((e) => !e.b.disabled);
        const levelEntries = activeEntries.length > 0 ? activeEntries : entries;
        const minPct = levelEntries.reduce((m, e) => Math.min(m, e.b.pct), 100);
        const modelFull = typeof cleanModelLabel === 'function' ? cleanModelLabel(modelLabel) : String(modelLabel || '').trim();
        const modelShort = formatQuotaModelShort(modelLabel);
        return (
          '<div class="agq-hd" data-level="' + classifyQuotaLevel(minPct) + '">' +
          '<span class="agq-hd-dot"></span>' +
          '<span class="agq-hd-name">' + escHtml(group.shortLabel) + '</span>' +
          '<span class="agq-badge">' + (isZh ? '当前' : 'Active') + '</span>' +
          (modelShort
            ? '<span class="agq-hd-model"' + (modelFull ? ' title="' + escHtml(modelFull) + '"' : '') + '>' + escHtml(modelShort) + '</span>'
            : '') +
          '</div>'
        );
      }

      function buildActiveBodyHtml(group, style, isZh, nowMs) {
        const entries = windowEntries(group);
        if (style === 'rings' || style === 'gauge') {
          const tiles = entries.map((e) => {
            const lvl = bucketLevel(e.b);
            const disAttr = bucketDisabledAttr(e.b, isZh);
            const t = formatQuotaCountdownLabel(e.b, isZh, nowMs, true);
            if (style === 'rings') {
              return (
                '<div class="agq-tile" data-level="' + lvl + '"' + disAttr + '>' +
                buildRingSvgHtml(e.b.pct, lvl, 24) +
                '<div class="agq-tile-tv"><span class="agq-tile-top">' + wl(e.label) + '<b>' + e.b.pct + '%</b></span><em>' + escHtml(t) + '</em></div></div>'
              );
            }
            return (
              '<div class="agq-tile agq-gtile" data-level="' + lvl + '"' + disAttr + '>' +
              '<div class="agq-gauge-dial">' + buildGaugeSvgHtml(e.b.pct, lvl) + '<b class="agq-gauge-pct">' + e.b.pct + '%</b></div>' +
              '<div class="agq-gmeta">' + wl(e.label) + '<em>' + escHtml(t) + '</em></div></div>'
            );
          }).join('');
          return '<div class="agq-tiles">' + tiles + '</div>';
        }
        if (style === 'compact') {
          return entries.map((e) => {
            const lvl = bucketLevel(e.b);
            const disAttr = bucketDisabledAttr(e.b, isZh);
            const shortT = formatQuotaCountdownLabel(e.b, isZh, nowMs, true);
            return '<div class="agq-crow" data-level="' + lvl + '"' + disAttr + '>' + wl(e.label) + buildCompactTicksHtml(e.b.pct, lvl) + '<b>' + e.b.pct + '%</b><em>' + escHtml(shortT) + '</em></div>';
          }).join('');
        }
        const viz = style === 'bar' ? (p, l) => buildContinuousBarHtml(p, l, 'agq-cbar-main') : style === 'dots' ? buildDotMatrixHtml : buildFiveSegBarHtml;
        return entries.map((e) => {
          const lvl = bucketLevel(e.b);
          const disAttr = bucketDisabledAttr(e.b, isZh);
          return (
            '<div class="agq-row" data-level="' + lvl + '"' + disAttr + '><div class="agq-head">' +
            wl(e.label) + '<b class="agq-pct">' + e.b.pct + '<small>%</small></b>' +
            '<span class="agq-time">' + escHtml(formatQuotaCountdownLabel(e.b, isZh, nowMs, false)) + '</span></div>' +
            viz(e.b.pct, lvl) + '</div>'
          );
        }).join('');
      }

      function buildOtherPoolHtml(group, style, isZh, nowMs) {
        const entries = windowEntries(group);
        const name = '<span class="agq-o-name">' + escHtml(group.shortLabel) + '</span>';
        const idle = '<em>' + (isZh ? '未在使用' : 'Idle') + '</em>';
        if (style === 'rings') {
          const items = entries.map((e) => {
            const lvl = bucketLevel(e.b);
            const disAttr = bucketDisabledAttr(e.b, isZh);
            return (
              '<div class="agq-o-rcol" data-level="' + lvl + '"' + disAttr + '><span class="agq-o-ring">' +
              buildRingSvgHtml(e.b.pct, lvl, 18) + '</span><div class="agq-o-rtv"><span class="agq-oi">' +
              wl(e.label) + '<b>' + e.b.pct + '%</b></span><em class="agq-o-time">' + escHtml(formatQuotaCountdownLabel(e.b, isZh, nowMs, true)) + '</em></div></div>'
            );
          }).join('');
          return '<div class="agq-o" data-ostyle="rings"><div class="agq-o-hd">' + name + idle + '</div><div class="agq-o-grid">' + items + '</div></div>';
        }
        if (style === 'text') {
          const items = entries.map((e) => {
            const lvl = bucketLevel(e.b);
            const disAttr = bucketDisabledAttr(e.b, isZh);
            return '<div class="agq-o-tcol" data-level="' + lvl + '"' + disAttr + '>' + wl(e.label) + '<b>' + e.b.pct + '%</b><em class="agq-o-time">' + escHtml(formatQuotaCountdownLabel(e.b, isZh, nowMs, true)) + '</em></div>';
          }).join('');
          return '<div class="agq-o" data-ostyle="text"><div class="agq-o-hd">' + name + idle + '</div><div class="agq-o-grid">' + items + '</div></div>';
        }
        if (style === 'segments') {
          const items = entries.map((e) => {
            const lvl = bucketLevel(e.b);
            const disAttr = bucketDisabledAttr(e.b, isZh);
            return '<div class="agq-o-col" data-level="' + lvl + '"' + disAttr + '><span class="agq-oi">' + wl(e.label) + buildMiniSegHtml(e.b.pct, lvl) + '<b>' + e.b.pct + '%</b></span><em class="agq-o-time">' + escHtml(formatQuotaCountdownLabel(e.b, isZh, nowMs, true)) + '</em></div>';
          }).join('');
          return '<div class="agq-o" data-ostyle="segments"><div class="agq-o-hd">' + name + idle + '</div><div class="agq-o-grid">' + items + '</div></div>';
        }
        if (style === 'rows') {
          const rows = entries.map((e) => {
            const lvl = bucketLevel(e.b);
            const disAttr = bucketDisabledAttr(e.b, isZh);
            return '<div class="agq-orow" data-level="' + lvl + '"' + disAttr + '>' + wl(e.label) + buildContinuousBarHtml(e.b.pct, lvl, 'agq-mb') + '<b>' + e.b.pct + '%</b><em>' + escHtml(formatQuotaCountdownLabel(e.b, isZh, nowMs, true)) + '</em></div>';
          }).join('');
          return '<div class="agq-o" data-ostyle="rows"><div class="agq-o-hd">' + name + idle + '</div>' + rows + '</div>';
        }
        const items = entries.map((e) => {
          const lvl = bucketLevel(e.b);
          const disAttr = bucketDisabledAttr(e.b, isZh);
          return '<div class="agq-o-col" data-level="' + lvl + '"' + disAttr + '><span class="agq-oi">' + wl(e.label) + buildContinuousBarHtml(e.b.pct, lvl, 'agq-mb') + '<b>' + e.b.pct + '%</b></span><em class="agq-o-time">' + escHtml(formatQuotaCountdownLabel(e.b, isZh, nowMs, true)) + '</em></div>';
        }).join('');
        return '<div class="agq-o" data-ostyle="lines"><div class="agq-o-hd">' + name + idle + '</div><div class="agq-o-grid">' + items + '</div></div>';
      }

      function buildMainQuotaHtml(groups, activeIdx, style, oStyle, modelLabel, isZh, nowMs) {
        const activeGroup = groups[activeIdx];
        const gearTip = isZh ? '调整显示样式与数据源' : 'Customize style & source';
        let html =
          '<button type="button" class="agq-gear-btn" data-agq-gear="true" title="' + escHtml(gearTip) + '" aria-label="' + escHtml(gearTip) + '">' +
          '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
          '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>' +
          '</svg></button>';
        html += buildActiveHeaderHtml(activeGroup, modelLabel, isZh);
        html += '<div class="agq-body">' + buildActiveBodyHtml(activeGroup, style, isZh, nowMs) + '</div>';
        if (oStyle !== 'hidden') {
          let others = '';
          for (let i = 0; i < groups.length; i++) {
            if (i === activeIdx || (!groups[i].fiveHour && !groups[i].weekly)) continue;
            others += buildOtherPoolHtml(groups[i], oStyle, isZh, nowMs);
          }
          if (others) html += '<div class="agq-sep"></div>' + others;
        }
        return html;
      }

      /* ---------------- floating style-switcher popover ---------------- */
      function formatSourceAge(fetchedAtMs, isZh) {
        if (!fetchedAtMs || fetchedAtMs <= 0) return '';
        const sec = Math.max(0, Math.floor((Date.now() - fetchedAtMs) / 1000));
        if (sec < 10) return isZh ? '刚刚' : 'just now';
        if (sec < 60) return sec + (isZh ? ' 秒前' : 's ago');
        const min = Math.floor(sec / 60);
        return min + (isZh ? ' 分钟前' : 'm ago');
      }

      function positionPopover(pop) {
        const anchor = document.getElementById('agq-quota');
        if (!anchor || typeof anchor.getBoundingClientRect !== 'function') return;
        const rect = anchor.getBoundingClientRect();
        const vw = window.innerWidth || 1200;
        const vh = window.innerHeight || 800;
        const popW = 268;
        const popH = pop.offsetHeight || 295;
        let left = rect.right + 8;
        if (left + popW > vw - 12) {
          left = Math.max(12, rect.left);
        }
        let top = Math.min(rect.top, vh - popH - 12);
        if (top < 12) top = 12;
        pop.style.left = Math.round(left) + 'px';
        pop.style.top = Math.round(top) + 'px';
      }

      function buildPopoverHtml() {
        const isZh = isZhUi();
        const styleOpts = isZh
          ? [
              ['segments', '分段格'],
              ['bar', '细线'],
              ['rings', '双环'],
              ['gauge', '仪表'],
              ['dots', '点阵'],
              ['compact', '紧凑']
            ]
          : [
              ['segments', 'Segments'],
              ['bar', 'Bar'],
              ['rings', 'Rings'],
              ['gauge', 'Gauge'],
              ['dots', 'Dots'],
              ['compact', 'Compact']
            ];
        const otherOpts = isZh
          ? [
              ['lines', '标签细线'],
              ['text', '纯文字'],
              ['segments', '迷你分段'],
              ['rings', '迷你环'],
              ['rows', '两行'],
              ['hidden', '不显示']
            ]
          : [
              ['lines', 'Lines'],
              ['text', 'Text'],
              ['segments', 'Mini Segs'],
              ['rings', 'Mini Rings'],
              ['rows', 'Rows'],
              ['hidden', 'Hidden']
            ];
        const sourceOpts = isZh
          ? [
              ['hybrid', '双源融合'],
              ['usage-monitor', '用量监控'],
              ['native', '宿主直连']
            ]
          : [
              ['hybrid', 'Hybrid'],
              ['usage-monitor', 'Monitor'],
              ['native', 'Native']
            ];

        const renderBtns = (list, currentVal, attrName) =>
          list
            .map(
              ([val, label]) =>
                '<button type="button" class="agq-pop-opt" data-' + attrName + '="' + val + '" data-active="' + (currentVal === val ? 'true' : 'false') + '">' +
                escHtml(label) + '</button>'
            )
            .join('');

        const curSrc = activeSnapshot ? activeSnapshot.activeSource : null;
        const srcText =
          curSrc === 'usage-monitor'
            ? (isZh ? 'usage-monitor 快照' : 'usage-monitor')
            : curSrc === 'native'
            ? (isZh ? '宿主实时直连' : 'native host')
            : isZh
            ? '等待数据'
            : 'waiting';
        const age = activeSnapshot ? formatSourceAge(activeSnapshot.fetchedAtMs, isZh) : '';
        const verStr = 'v' + (typeof DISPLAY_VERSION !== 'undefined' ? DISPLAY_VERSION : '0.0.1');
        const upd = updateState.checked;
        const hasUpd = Boolean(upd && upd.ok && (upd.updateAvailable || upd.canSyncMain));
        let updLabel = isZh ? '检查更新' : 'Update';
        if (updateState.applying) updLabel = isZh ? '更新中…' : 'Updating…';
        else if (updateState.checking) updLabel = isZh ? '检查中…' : 'Checking…';
        else if (hasUpd) {
          updLabel = upd.updateAvailable
            ? (isZh ? '更新 v' + upd.latestVersion : 'Get v' + upd.latestVersion)
            : (isZh ? '同步更新' : 'Sync');
        } else if (updateState.msg) {
          updLabel = updateState.msg;
        }

        return (
          '<div class="agq-pop-hd">' +
          '<span class="agq-pop-title">' + (isZh ? '模型额度样式' : 'Quota Style') + ' <small style="opacity:.55;font-weight:500">' + escHtml(verStr) + '</small></span>' +
          '<span class="agq-pop-actions">' +
          '<button type="button" class="agq-pop-icon-btn" data-agq-refresh="true">' + (isZh ? '↻ 刷新' : '↻ Refresh') + '</button>' +
          '</span></div>' +
          '<div class="agq-pop-sec"><div class="agq-pop-lbl">' + (isZh ? '当前模型池' : 'Active Pool') + '</div><div class="agq-pop-grid">' +
          renderBtns(styleOpts, currentStyle, 'agq-style') + '</div></div>' +
          '<div class="agq-pop-sec"><div class="agq-pop-lbl">' + (isZh ? '其他模型池' : 'Other Pools') + '</div><div class="agq-pop-grid">' +
          renderBtns(otherOpts, otherStyle, 'agq-ostyle') + '</div></div>' +
          '<div class="agq-pop-sec"><div class="agq-pop-lbl">' + (isZh ? '额度数据源' : 'Data Source') + '</div><div class="agq-pop-grid">' +
          renderBtns(sourceOpts, quotaSource, 'agq-source') + '</div></div>' +
          '<div class="agq-pop-foot">' +
          '<span class="agq-pop-status">' + escHtml((isZh ? '来源：' : 'Source: ') + srcText + (age ? ' · ' + age : '')) + '</span>' +
          '<span class="agq-pop-foot-btns">' +
          '<button type="button" class="agq-pop-upd" data-agq-update="true" data-has-update="' + (hasUpd ? 'true' : 'false') + '">' + escHtml(updLabel) + '</button>' +
          '<button type="button" class="agq-pop-lang" data-agq-lang="true">' + (isZh ? 'EN' : '中文') + '</button>' +
          '</span>' +
          '</div>'
        );
      }

      function closePopover() {
        popoverOpen = false;
        const pop = document.getElementById('agq-quota-popover');
        if (pop) pop.remove();
        const mount = document.getElementById('agq-quota');
        if (mount) mount.removeAttribute('data-popover-open');
      }

      function renderPopover() {
        if (!popoverOpen || disposed) return;
        let pop = document.getElementById('agq-quota-popover');
        if (!pop) {
          pop = document.createElement('div');
          pop.id = 'agq-quota-popover';
          pop.setAttribute('role', 'dialog');
          pop.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const target = ev.target && ev.target.closest ? ev.target.closest('button') : null;
            if (!target) return;
            const st = target.getAttribute('data-agq-style');
            if (st) {
              currentStyle = normalizeQuotaStyle(st);
              persistConfigPatch({ quotaStyle: currentStyle });
              renderQuota();
              renderPopover();
              return;
            }
            const ost = target.getAttribute('data-agq-ostyle');
            if (ost) {
              otherStyle = normalizeQuotaOtherStyle(ost);
              persistConfigPatch({ quotaOtherStyle: otherStyle });
              renderQuota();
              renderPopover();
              return;
            }
            const src = target.getAttribute('data-agq-source');
            if (src) {
              quotaSource = normalizeQuotaSource(src);
              persistConfigPatch({ quotaSource });
              recomputeActiveSnapshot();
              if (quotaSource === 'native' || quotaSource === 'hybrid') {
                void fetchQuota(true, { manual: true });
              }
              if (quotaSource === 'usage-monitor' || quotaSource === 'hybrid') {
                requestUsageMonitorQuota();
              }
              renderQuota();
              renderPopover();
              return;
            }
            if (target.getAttribute('data-agq-lang') === 'true') {
              language = language === 'zh' ? 'en' : 'zh';
              persistConfigPatch({ language });
              renderQuota();
              renderPopover();
              return;
            }
            if (target.getAttribute('data-agq-refresh') === 'true') {
              void refreshQuotaManual();
              return;
            }
            if (target.getAttribute('data-agq-update') === 'true') {
              const upd = updateState.checked;
              const hasUpd = Boolean(upd && upd.ok && (upd.updateAvailable || upd.canSyncMain));
              if (hasUpd && typeof window.__agqApplyUpdate === 'function' && !updateState.applying) {
                updateState.applying = true;
                renderPopover();
                reqCounter += 1;
                window.__agqApplyUpdate(JSON.stringify({ reqId: 'u-' + reqCounter, ref: upd.targetRef }));
              } else if (typeof window.__agqCheckUpdate === 'function' && !updateState.checking && !updateState.applying) {
                updateState.checking = true;
                updateState.msg = '';
                renderPopover();
                reqCounter += 1;
                window.__agqCheckUpdate(JSON.stringify({ reqId: 'u-' + reqCounter }));
              }
            }
          });
          document.body.appendChild(pop);
        }
        pop.innerHTML = buildPopoverHtml();
        positionPopover(pop);
        const mount = document.getElementById('agq-quota');
        if (mount) mount.setAttribute('data-popover-open', 'true');
      }

      function togglePopover(forceState) {
        const next = typeof forceState === 'boolean' ? forceState : !popoverOpen;
        if (!next) {
          closePopover();
          return;
        }
        popoverOpen = true;
        renderPopover();
      }

      /* ---------------- mount & render ---------------- */
      function isHorizontalFlexRow(el) {
        if (!el) return false;
        try {
          if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
            const cs = window.getComputedStyle(el);
            if (cs && cs.display) {
              if (cs.display === 'flex' || cs.display === 'inline-flex') {
                return cs.flexDirection !== 'column' && cs.flexDirection !== 'column-reverse';
              }
              return false;
            }
          }
        } catch {}
        const cls = typeof el.className === 'string' ? el.className : '';
        if (!cls) return false;
        const tokens = cls.trim().split(/\s+/);
        return (tokens.includes('flex') || tokens.includes('inline-flex')) && !tokens.includes('flex-col') && !tokens.includes('flex-col-reverse');
      }

      function resolveQuotaMountTarget(settingsBtn) {
        const directParent = settingsBtn && settingsBtn.parentElement;
        if (!settingsBtn || !directParent) return null;
        let anchor = settingsBtn;
        let parent = directParent;
        for (
          let depth = 0;
          depth < 3 &&
          parent &&
          parent.parentElement &&
          parent.parentElement !== document.body &&
          parent.parentElement !== document.documentElement &&
          isHorizontalFlexRow(parent);
          depth++
        ) {
          anchor = parent;
          parent = parent.parentElement;
        }
        if (parent !== directParent && !isHorizontalFlexRow(parent)) {
          return { parent, anchor };
        }
        return { parent: directParent, anchor: settingsBtn };
      }

      function ensureQuotaMount() {
        const settingsBtn = document.querySelector('[data-testid="settings-button"]');
        const target = resolveQuotaMountTarget(settingsBtn);
        if (!target) return null;
        const { parent, anchor } = target;
        let el = document.getElementById('agq-quota');
        if (!el) {
          el = document.createElement('div');
          el.id = 'agq-quota';
          el.className = 'agq-quota';
        }
        if (!el.__agqClickBound && typeof el.addEventListener === 'function') {
          el.__agqClickBound = true;
          el.addEventListener('click', (ev) => {
            if (disposed) return;
            const gear = ev.target && ev.target.closest ? ev.target.closest('[data-agq-gear="true"]') : null;
            if (gear) {
              ev.preventDefault();
              ev.stopPropagation();
              togglePopover();
              return;
            }
            void refreshQuotaManual();
          });
          el.addEventListener('contextmenu', (ev) => {
            if (disposed) return;
            ev.preventDefault();
            ev.stopPropagation();
            togglePopover(true);
          });
        }
        if (el.parentElement !== parent || el.nextElementSibling !== anchor) {
          try {
            parent.insertBefore(el, anchor);
          } catch {
            return null;
          }
        }
        return el;
      }

      function recomputeActiveSnapshot() {
        activeSnapshot = selectDualSourceQuota({
          mode: quotaSource,
          usageMonitor: usageMonitorState,
          native: nativeState,
          nowMs: Date.now(),
          staleAfterMs: STALE_AFTER_MS
        });
      }

      function renderQuota() {
        if (disposed) return;
        const groups = activeSnapshot && Array.isArray(activeSnapshot.groups) ? activeSnapshot.groups : [];
        if (groups.length === 0) {
          cleanupQuotaDom();
          return;
        }
        const nowMs = Date.now();
        const isZh = isZhUi();
        const modelLabel = readCurrentModelLabel();
        lastModelLabel = modelLabel;
        const activeIdx = Math.max(0, matchActiveQuotaGroupIndex(groups, modelLabel));
        if (!groups[activeIdx]) {
          cleanupQuotaDom();
          return;
        }

        const el = ensureQuotaMount();
        if (!el) return;
        el.setAttribute('data-style', currentStyle);
        el.setAttribute('data-ostyle', otherStyle);
        if (popoverOpen) el.setAttribute('data-popover-open', 'true');
        else el.removeAttribute('data-popover-open');
        el.setAttribute('title', isZh ? '单击刷新额度 · 右键或点右上角图标切换样式' : 'Click to refresh · Right-click or gear for style');
        el.innerHTML = buildMainQuotaHtml(groups, activeIdx, currentStyle, otherStyle, modelLabel, isZh, nowMs);
        if (popoverOpen) renderPopover();
      }

      function applyNativeResponse(res, nowMs = Date.now(), opts = null) {
        if (disposed) return false;
        const groups = parseQuotaSummary(res);
        lastFetchAt = nowMs;
        if (groups.length > 0) {
          nativeState = {
            groups,
            fetchedAtMs: nowMs,
            manual: Boolean(opts && opts.manual),
            source: 'native'
          };
          recomputeActiveSnapshot();
          renderQuota();
          return true;
        }
        return false;
      }

      function requestUsageMonitorQuota() {
        try {
          if (typeof window.__agqRequestUsageMonitorQuota === 'function') {
            window.__agqRequestUsageMonitorQuota('');
          }
        } catch {}
      }

      window.__agq_on_usage_monitor_snapshot = (rawSnap) => {
        if (disposed) return;
        const parsed = parseUsageMonitorSnapshot(rawSnap);
        if (parsed) {
          usageMonitorState = parsed;
          recomputeActiveSnapshot();
          renderQuota();
        }
      };

      window.__agq_on_update_checked = (_reqId, res) => {
        if (disposed) return;
        updateState.checking = false;
        updateState.checked = res && typeof res === 'object' ? res : null;
        if (!res || !res.ok) {
          updateState.msg = isZhUi() ? '检查失败' : 'Failed';
        } else if (!res.updateAvailable && !res.canSyncMain) {
          updateState.msg = isZhUi() ? '已是最新' : 'Latest';
        } else {
          updateState.msg = '';
        }
        if (popoverOpen) renderPopover();
      };

      window.__agq_on_update_applied = (_reqId, res) => {
        if (disposed) return;
        updateState.applying = false;
        if (res && res.ok && res.applied) {
          updateState.checked = null;
          updateState.msg = isZhUi() ? '已更新重启中' : 'Updated';
        } else {
          updateState.msg = isZhUi() ? '更新失败' : 'Failed';
        }
        if (popoverOpen) renderPopover();
      };

      window.__agq_set_quota_style = (nextStyle) => {
        if (disposed) return;
        currentStyle = normalizeQuotaStyle(nextStyle);
        renderQuota();
      };

      window.__agq_set_quota_other_style = (nextStyle) => {
        if (disposed) return;
        otherStyle = normalizeQuotaOtherStyle(nextStyle);
        renderQuota();
      };

      async function fetchQuota(force = false, opts = null) {
        if (disposed || document.hidden) return;
        if (quotaSource === 'usage-monitor') {
          if (opts && opts.manual) requestUsageMonitorQuota();
          return;
        }
        const manual = Boolean(opts && opts.manual);
        const wantForce = Boolean(force);
        const nowBefore = Date.now();
        if (wantForce && !manual && lastForceFetchAt > 0 && nowBefore - lastForceFetchAt < FORCE_COOLDOWN_MS) return;
        if (wantForce && manual && lastForceFetchAt > 0 && nowBefore - lastForceFetchAt < CLICK_FORCE_COOLDOWN_MS) return;
        if (fetchInFlight) return;
        const svc = findCloudCodeService();
        if (!svc) return;
        fetchInFlight = true;
        try {
          internalFetchDepth++;
          let req;
          try {
            req = svc.retrieveUserQuotaSummary(wantForce);
          } finally {
            internalFetchDepth--;
          }
          const res = await req;
          if (disposed) return;
          const now = Date.now();
          if (wantForce) lastForceFetchAt = now;
          applyNativeResponse(res, now, { manual });
        } catch {
          cachedService = null;
          untapCloudCodeService();
        } finally {
          fetchInFlight = false;
        }
      }

      function refreshQuotaManual() {
        if (quotaSource === 'hybrid' || quotaSource === 'usage-monitor') {
          requestUsageMonitorQuota();
        }
        if (quotaSource === 'hybrid' || quotaSource === 'native') {
          void fetchQuota(true, { manual: true });
        }
      }

      function checkDomAndModel() {
        if (disposed || document.hidden) return;
        const groups = activeSnapshot && Array.isArray(activeSnapshot.groups) ? activeSnapshot.groups : [];
        if (groups.length === 0) {
          if (!fetchInFlight && Date.now() - lastFetchAt >= 5000) {
            void fetchQuota(false);
          }
          return;
        }
        const settingsBtn = document.querySelector('[data-testid="settings-button"]');
        const target = resolveQuotaMountTarget(settingsBtn);
        const el = document.getElementById('agq-quota');
        const needsRemount = Boolean(target && (!el || el.parentElement !== target.parent || el.nextElementSibling !== target.anchor));
        const curModel = readCurrentModelLabel();
        if (needsRemount || (curModel && curModel !== lastModelLabel)) {
          renderQuota();
        }
      }

      const observer =
        typeof MutationObserver !== 'undefined'
          ? new MutationObserver(() => {
              if (disposed || obsTimer) return;
              obsTimer = setTimeout(() => {
                obsTimer = null;
                checkDomAndModel();
              }, 250);
            })
          : null;
      if (observer && document.body) {
        try { observer.observe(document.body, { childList: true, subtree: true }); } catch {}
      }

      const onWake = () => {
        if (disposed || document.hidden) return;
        if (quotaSource !== 'native') requestUsageMonitorQuota();
        const groups = activeSnapshot ? activeSnapshot.groups : null;
        if (!groups || hasExpiredQuotaBucket(groups, Date.now())) {
          void fetchQuota(true);
        } else {
          renderQuota();
        }
      };

      const onDocClick = (ev) => {
        if (disposed) return;
        if (popoverOpen) {
          const pop = document.getElementById('agq-quota-popover');
          const quotaEl = document.getElementById('agq-quota');
          if (pop && !pop.contains(ev.target) && (!quotaEl || !quotaEl.contains(ev.target))) {
            closePopover();
          }
        }
        if (clickCheckTimer) clearTimeout(clickCheckTimer);
        clickCheckTimer = setTimeout(() => {
          clickCheckTimer = null;
          checkDomAndModel();
        }, 120);
      };

      const onKeyDown = (ev) => {
        if (popoverOpen && ev.key === 'Escape') {
          closePopover();
        }
      };

      document.addEventListener('visibilitychange', onWake);
      window.addEventListener('focus', onWake);
      document.addEventListener('click', onDocClick, true);
      document.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('popstate', onDocClick);

      fetchTimer = setInterval(() => {
        if (disposed || document.hidden) return;
        const groups = activeSnapshot ? activeSnapshot.groups : null;
        const umStale = !usageMonitorState || usageMonitorState.isStale || Date.now() - usageMonitorState.fetchedAtMs > STALE_AFTER_MS;
        if (quotaSource === 'native' || (quotaSource === 'hybrid' && (umStale || !groups || hasExpiredQuotaBucket(groups, Date.now())))) {
          void fetchQuota(Boolean(!groups || hasExpiredQuotaBucket(groups, Date.now())));
        }
      }, FETCH_INTERVAL_MS);

      tickTimer = setInterval(() => {
        if (disposed || document.hidden) return;
        recomputeActiveSnapshot();
        const groups = activeSnapshot ? activeSnapshot.groups : null;
        if (!groups || groups.length === 0) return;
        renderQuota();
        if (hasExpiredQuotaBucket(groups, Date.now()) && Date.now() - lastForceFetchAt >= FORCE_COOLDOWN_MS) {
          void fetchQuota(true);
        }
      }, TICK_INTERVAL_MS);

      // Immediate initial render from usage-monitor snapshot if available, plus background native sync if needed
      if (activeSnapshot && activeSnapshot.groups && activeSnapshot.groups.length > 0) {
        renderQuota();
      }
      if (quotaSource !== 'usage-monitor') {
        void fetchQuota(false);
      }

      if (Array.isArray(window.__agq_cleanup_fns)) {
        window.__agq_cleanup_fns.push(() => {
          disposed = true;
          untapCloudCodeService();
          if (fetchTimer) clearInterval(fetchTimer);
          if (tickTimer) clearInterval(tickTimer);
          if (obsTimer) clearTimeout(obsTimer);
          if (clickCheckTimer) clearTimeout(clickCheckTimer);
          if (observer) {
            try { observer.disconnect(); } catch {}
          }
          document.removeEventListener('visibilitychange', onWake);
          window.removeEventListener('focus', onWake);
          document.removeEventListener('click', onDocClick, true);
          document.removeEventListener('keydown', onKeyDown, true);
          window.removeEventListener('popstate', onDocClick);
          for (const k of ['__agq_quota_status', '__agq_on_usage_monitor_snapshot', '__agq_on_update_checked', '__agq_on_update_applied', '__agq_set_quota_style', '__agq_set_quota_other_style']) {
            try { delete window[k]; } catch { window[k] = null; }
          }
          cleanupQuotaDom();
        });
      }
    })();
  }
