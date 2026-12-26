// The app's only connection to the server. Sign-in is an HttpOnly cookie,
// so no token is ever visible to page scripts.
const server = import.meta.env.VITE_API_URL || '';

async function request(method, path, data) {
  const response = await fetch(`${server}/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(data ?? {}),
  });
  const result = await response.json().catch(() => ({}));
  if (response.ok) return result;
  const error = new Error(result.error || 'Something went wrong. Please try again.');
  error.status = response.status;
  error.response = { status: response.status, data: result };
  throw error;
}
async function upload(file, isPublic) {
  const response = await fetch(`${server}/api/files?${new URLSearchParams({ name: file.name, public: isPublic ? '1' : '0' })}`, {
    method: 'POST', credentials: 'same-origin', body: file,
    headers: { 'X-Pollee-Upload': '1', 'Content-Type': file.type || 'application/octet-stream' },
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'The file could not be uploaded.');
  return result.file_uri;
}
const get = (path) => request('GET', path);
const post = (path, data) => request('POST', path, data);
const patch = (path, data) => request('PATCH', path, data);

const records = (entity) => {
  const base = `/records/${entity}`;
  const find = (filter, sort, limit) => post(`${base}/find`, { filter, ...(sort && typeof sort === 'object' ? sort : { sort, limit }) });
  const one = (id) => `${base}/${encodeURIComponent(id)}`;
  return {
    list: (sort, limit) => find({}, sort, limit),
    filter: find,
    create: (data) => post(base, data),
    bulkCreate: (items) => post(base, items),
    update: (id, data) => patch(one(id), data),
    bulkUpdate: (items) => Promise.all(items.map(({ id, ...data }) => patch(one(id), data))),
    delete: (id) => request('DELETE', one(id)),
  };
};

const goTo = (path) => window.location.assign(path);

export const pollee = {
  auth: {
    me: () => get('/me'),
    updateMe: (data) => patch('/me', data),
    register: (data) => post('/auth/register', data),
    verifyOtp: (data) => post('/auth/verify', data),
    resendOtp: (email) => post('/auth/resend', { email }),
    loginViaEmailPassword: (email, password) => post('/auth/login', { email, password }),
    resetPasswordRequest: (email) => post('/auth/forgot', { email }),
    resetPassword: (data) => post('/auth/reset', data),
    logout: async () => { await post('/auth/logout').catch(() => {}); goTo('/login'); },
    continueWithGoogle: (returnTo) => goTo(`/api/auth/google?${new URLSearchParams({ returnTo })}`),
    redirectToLogin: () => goTo(`/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`),
  },
  votes: {
    cast: (data) => post('/votes', data),
    mine: (pollId) => get(`/votes/mine${pollId ? `?poll_id=${encodeURIComponent(pollId)}` : ''}`),
    // { [pollId]: { total, options: { [optionId]: votes } } }
    tallies: (pollId) => get(`/votes/tallies${pollId ? `?poll_id=${encodeURIComponent(pollId)}` : ''}`),
    report: (from, to) => get(`/votes/report?${new URLSearchParams({ from, to })}`),
    supported: () => get('/votes/supported'),
  },
  entities: new Proxy({}, {
    get: (_, name) => (name === 'User'
      ? { list: () => get('/members'), update: (id, data) => patch(`/members/${encodeURIComponent(id)}`, data) }
      : records(name)),
  }),
  functions: { invoke: async (name, data) => ({ data: await post(`/actions/${name}`, data) }) },
  // Files open at their own path for whoever is allowed to see them.
  files: {
    uploadPublic: (file) => upload(file, true),
    uploadPrivate: (file) => upload(file, false),
  },
  translate: (type, id, lang) => post('/actions/translate', { type, id, lang }),
  config: () => get('/config'),
  // How many independent nodes have verified a closed poll's result.
  agreement: (pollId) => get(`/net/agreement/${encodeURIComponent(pollId)}`),
};
