const ACTIVITY_RULES = [
  ['question', /waiting for your answer|waiting for answer|question|clarification/],
  ['permission', /permission|approval|authoriz|allow once|waiting for access/],
  ['honeycomb', /delegat|subagent|parallel agent|background agent|task status|task_/],
  ['ripple', /explor|search|read file|list file|grep|glob|repo.?map|find file|web search/],
  ['matrix', /edit|write|patch|delete|modify|file change/],
  ['terminal', /terminal|shell|command|bash|execute/],
  ['verify', /verif|test|lint|type.?check|build|check/],
];

export function activityLoaderKind(label) {
  const value = String(label || '').toLowerCase();
  return ACTIVITY_RULES.find(([, pattern]) => pattern.test(value))?.[0] || 'thinking';
}

export function activityLoaderMarkup(label) {
  const kind = activityLoaderKind(label);
  let body = '';
  if (kind === 'ripple') {
    body = '<span></span>'.repeat(9);
  } else if (kind === 'honeycomb') {
    body = '<i></i>'.repeat(7);
  } else if (kind === 'matrix') {
    body = '<i></i><i></i><i></i>';
  } else if (kind === 'terminal') {
    body = '<i></i><b></b>';
  } else if (kind === 'permission' || kind === 'question') {
    body = '<i></i><b></b><em></em>';
  } else if (kind === 'verify') {
    body = '<i></i><b></b>';
  } else {
    body = '<i></i><b></b><em></em>';
  }
  return `<span class="activity-loader activity-loader--${kind}" aria-hidden="true">${body}</span>`;
}

export const ACTIVITY_LOADER_KINDS = Object.freeze(ACTIVITY_RULES.map(([kind]) => kind).concat('thinking'));
