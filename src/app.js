'use strict';

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');

const env = require('./config/env');
const routes = require('./routes');
const { getSwaggerSpec } = require('./docs/swagger');
const { notFoundHandler, errorHandler } = require('./middleware/error.middleware');

const app = express();

// req.ip comes from the socket unless proxies are configured (see env.js).
app.set('trust proxy', env.trustProxyHops);

/* ----------------------------- Core middleware ---------------------------- */
app.use(helmet());
app.use(
  cors({
    origin: env.corsOrigin === '*' ? true : env.corsOrigin.split(',').map((s) => s.trim()),
    // Browsers may reuse a preflight answer for 10 minutes instead of sending
    // an OPTIONS request before every call (the default is 5 seconds).
    maxAge: 600,
  })
);
app.use(express.json({ limit: '10kb' }));
app.use(express.urlencoded({ extended: true }));

if (!env.isTest) {
  app.use(morgan(env.isProduction ? 'combined' : 'dev'));
}

/* -------------------------------- API docs ------------------------------- */
// Swagger UI is set up on the first docs request rather than at startup, so
// generating the spec does not delay a (cold) start.
let docsRouter = null;
app.use('/api-docs', (req, res, next) => {
  if (!docsRouter) {
    // eslint-disable-next-line global-require
    const swaggerUi = require('swagger-ui-express');
    const router = express.Router();
    router.use(
      swaggerUi.serve,
      swaggerUi.setup(getSwaggerSpec(), {
        explorer: true,
        swaggerOptions: { persistAuthorization: true },
        customSiteTitle: 'Web Game Center API Docs',
      })
    );
    docsRouter = router; // only once fully built, so a failed build is retried
  }
  return docsRouter(req, res, next);
});
// Raw spec (handy for codegen / Postman import).
app.get('/api-docs.json', (_req, res) => res.json(getSwaggerSpec()));

/* -------------------------------- Routes --------------------------------- */
app.get('/', (_req, res) => {
  res.json({
    success: true,
    message: 'Web Game Center API',
    data: { docs: '/api-docs', health: '/api/health' },
  });
});

app.use('/api', routes);

/* --------------------------- Error handling ------------------------------ */
app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
