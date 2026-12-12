// Only keep markers from plausible API uses. A single file may contain both migration advice and real calls.
export const FCM_LEGACY_SEND = /\b(?:fcm\.googleapis\.com\/fcm\/send|gcm-http\.googleapis\.com\/gcm\/send)\b/;
export const FCM_INSTANCE_ID = /\biid\.googleapis\.com\b/;
export const FCM_DEVICE_GROUP = /\bfcm\.googleapis\.com\/(?:fcm\/|gcm\/|iid\/)?notification\b/;
export const FCM_LEGACY_TOPIC_METHOD = /\b(?:subscribeToTopicLegacy|unsubscribeFromTopicLegacy)\b/;

const endpoints = [FCM_LEGACY_SEND, FCM_INSTANCE_ID, FCM_DEVICE_GROUP].map((re) => re.source).join('|');
const hint = new RegExp([endpoints, FCM_LEGACY_TOPIC_METHOD.source].join('|'));
const endpointValue = new RegExp('^(?:(?:https?:)?//)?(' + endpoints + ')(?=$|[/?#]|:\\d+(?:/|$))');
const topic = FCM_LEGACY_TOPIC_METHOD.source;
const methodKey = new RegExp('^' + topic + '$');
const methodUse = new RegExp('\\.\\s*(' + topic + ')|(' + topic + ')\\s*(?:\\?\\.)?\\(');

/** Lightweight lexer for the bounded FCM scan. Quotes protect // and # inside URLs from comment stripping. */
export function fcmMarkers(raw: string, extension: string): string {
  if (!hint.test(raw)) return '';
  const hashOnly = ['.py', '.rb', '.sh'].includes(extension);
  const hash = hashOnly || extension === '.php';
  const markers = new Set<string>();
  const code: string[] = [];
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const slash = !hashOnly && ch === '/';
    const line = (hash && ch === '#') || (slash && raw[i + 1] === '/');
    const block = slash && raw[i + 1] === '*';
    if (!line && !block && ch !== '"' && ch !== "'" && ch !== '`') continue;
    code.push(raw.slice(start, i));
    if (line || block) {
      const end = raw.indexOf(block ? '*/' : '\n', i + (block ? 2 : 1));
      i = end < 0 ? raw.length : end + (block ? 1 : 0);
    } else {
      const open = i;
      for (i++; i < raw.length && raw[i] !== ch; i++) {
        if (raw[i] === '\\') i++;
      }
      const value = raw.slice(open + 1, i).trim();
      const endpoint = endpointValue.exec(value)?.[1];
      if (endpoint) markers.add(endpoint);
      // client["method"](...) is a call, but ["method"] alone may just list deprecated names.
      if (methodKey.test(value) && /\[\s*$/.test(raw.slice(start, open)) && /^\s*\]\s*(?:\?\.)?\(/.test(raw.slice(i + 1))) {
        markers.add(value);
      }
    }
    start = i + 1;
  }
  code.push(raw.slice(start));
  const outside = code.join(' ');
  const method = methodUse.exec(outside);
  if (method) markers.add(method[1] ?? method[2]);
  // Shell commands and assignments can use an unquoted URL.
  if (extension === '.sh') {
    for (const word of outside.split(/[\s;|&]+/)) {
      const endpoint = endpointValue.exec(word.replace(/^(?:--url|[A-Za-z_]\w*)=/, ''))?.[1];
      if (endpoint) markers.add(endpoint);
    }
  }
  return [...markers].join('\n');
}
