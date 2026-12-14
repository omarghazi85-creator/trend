// Development-only browser adapter for the public card verification screen.
 // No automatic startup, external dependencies, storage, analytics or polling.
const levels = Object.freeze({reader:'قارئ',participant:'مشارك',contributor:'مساهم',distinguished:'مساهم متميز',honorary:'شرفي'});
const statuses = Object.freeze({active:'سارية',expiring:'قاربت على الانتهاء',expired:'منتهية',suspended:'معلقة'});
const SITE_ORIGIN = 'https://arabiatrend.com';
const validToken = value => typeof value === 'string' && value.length === 64 && /^[a-f0-9]{64}$/.test(value);
const message = text => ({message:text,level:'',status:'',expires_on:''});

export function consumeCardFragment(location, history) {
  const fragment = location.hash;
  if (!fragment) return null;
  // Remove even malformed fragments before any network call. Fail closed if
  // the browser cannot clear history; no token is persisted by this module.
  try { history.replaceState(null, '', location.pathname + location.search); }
  catch { return null; }
  // replaceState can be ignored by an inactive document or a host wrapper.
  // Never transmit a token while the fragment remains visible to other code.
  if (location.hash !== '') return null;
  const match = /^#token=([a-f0-9]{64})$/.exec(fragment);
  return match && match[0] === fragment ? match[1] : null;
}

export async function verifyCard(token, endpoint, origin, send = globalThis.fetch) {
  if (!validToken(token)) return message('رمز التحقق غير صالح');
  // A configuration error must never turn the caller's origin into a token destination.
  if (origin !== SITE_ORIGIN) return message('خدمة التحقق غير متاحة');
  let url;
  try {
    url = new URL(endpoint, origin);
    if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password || url.hash ||
        !((url.pathname === '/wp-json/atn-community/v1/verify' && !url.search) ||
          (url.pathname === '/' && url.search === '?rest_route=/atn-community/v1/verify'))) {
      return message('خدمة التحقق غير متاحة');
    }
    const response = await send(url.href, {
      method:'POST', credentials:'omit', cache:'no-store', redirect:'error',
      referrerPolicy:'no-referrer', headers:{'Content-Type':'application/json','Accept':'application/json'},
      body:JSON.stringify({token})
    });
    if (response.status === 404) return message('لم يتم العثور على العضوية');
    if (response.status === 429) return message('تجاوزت الحد المسموح للطلبات، حاول لاحقًا');
    if (!response.ok) return message('خدمة التحقق غير متاحة');
    const data = await response.json();
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        typeof data.level !== 'string' || typeof data.status !== 'string' ||
        !Object.hasOwn(levels,data.level) || !Object.hasOwn(statuses,data.status) ||
        typeof data.expires_on !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(data.expires_on)) {
      return message('خدمة التحقق غير متاحة');
    }
    const date = new Date(data.expires_on+'T00:00:00Z');
    if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0,10) !== data.expires_on) {
      return message('خدمة التحقق غير متاحة');
    }
    return {message:'العضوية لا تمثل اعتمادًا صحفيًا رسميًا',level:levels[data.level],
      status:statuses[data.status],expires_on:data.expires_on};
  } catch {
    return message('خدمة التحقق غير متاحة');
  }
}

// The future page passes existing accessible text nodes; no HTML injection.
export function renderVerification(nodes, result) {
  for (const key of ['message','level','status','expires_on']) nodes[key].textContent = result[key];
}
