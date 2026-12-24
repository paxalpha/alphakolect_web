import alphakolect from '@alphakolect/config/eslint';

const LEGACY = {
  group: ['**/legacy/**'],
  message: 'legacy/ is a read-only reference; do not import from it.',
};

/**
 * Module boundaries of apps/api (TA-10; OPEN-19: "enforced by folder convention + lint"). Each module may use only the
 * modules listed for it — the direction of dependency, which keeps the graph free of cycles — and only through their
 * public entry file, `../<module>/index.js`. Shared code lives in `src/platform`. The composition root
 * (`src/platform/http/app.ts`) wires the modules together and is not a module.
 */
export const MODULE_DEPENDENCIES = {
  health: [],
  audit: [],
  identity: ['audit'],
  tenancy: ['audit', 'identity'],
  platform: ['audit', 'identity', 'tenancy'],
  ledger: ['audit', 'identity', 'tenancy'],
  customers: ['audit', 'identity', 'tenancy'],
  savings: ['audit', 'identity', 'tenancy', 'customers'],
  loans: ['audit', 'identity', 'tenancy', 'customers'],
  investments: ['audit', 'identity', 'tenancy', 'customers'],
  payments: ['audit', 'identity', 'tenancy'],
};
const MODULES = Object.keys(MODULE_DEPENDENCIES);

const boundaries = MODULES.map((module) => ({
  files: [`apps/api/src/modules/${module}/**/*.ts`],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          LEGACY,
          ...MODULES.filter((other) => other !== module).map((other) =>
            MODULE_DEPENDENCIES[module].includes(other)
              ? {
                  group: [`../${other}/*`, `!../${other}/index.js`],
                  message: `Import the ${other} module only through ../${other}/index.js (TA-10).`,
                }
              : {
                  group: [`../${other}`, `../${other}/*`],
                  message: `The ${module} module may not depend on ${other} (TA-10: ${module} may use ${
                    MODULE_DEPENDENCIES[module].join(', ') || 'no other module'
                  }).`,
                },
          ),
        ],
      },
    ],
  },
}));

/**
 * The web app's security rules (P13 plan §3.3): the browser keeps no token or record of its own, every request goes
 * through the generated client, nothing is injected as HTML, and the first release has no copy or print of data
 * (owner decision OD-5).
 */
const STORAGE = 'The web app keeps nothing in browser storage: the session is HttpOnly cookies of the API.';
const COPY = 'No copy or print of data in the first release (owner decision OD-5).';
const web = [
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'localStorage', message: STORAGE },
        { name: 'sessionStorage', message: STORAGE },
        { name: 'indexedDB', message: STORAGE },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'window', property: 'localStorage', message: STORAGE },
        { object: 'window', property: 'sessionStorage', message: STORAGE },
        { object: 'window', property: 'print', message: COPY },
        { object: 'navigator', property: 'clipboard', message: COPY },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: 'No raw HTML: text is rendered as text.',
        },
        {
          selector: 'CallExpression[callee.name=/^(Number|parseFloat|parseInt)$/]',
          message: 'Money is text here: format and read it with src/money.ts, never as a number.',
        },
        {
          selector: "CallExpression[callee.name='fetch']",
          message: 'Call the API through the generated API client (src/api/client.ts).',
        },
        {
          selector:
            "MemberExpression[object.object.name='process'][object.property.name='env'][property.name!='NODE_ENV']",
          message: 'Configuration is read in src/env.ts only.',
        },
      ],
    },
  },
  {
    // The two places that hand requests to the network: the cookie client, and the agent screens' bearer client.
    files: ['apps/web/src/api/client.ts', 'apps/web/src/agent/agent-client.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
];

export default [...alphakolect, ...boundaries, ...web];
