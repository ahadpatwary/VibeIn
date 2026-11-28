import type { ErrorRequestHandler } from 'express';
import type { Logger } from '../../core/logger/logger';

export const createErrorHandler =
  (logger: Logger): ErrorRequestHandler =>
  (err, req, res, next) => {
    if (res.headersSent) return next(err);
    logger.error({ err, method: req.method, path: req.path }, 'Unhandled HTTP error');
    res.status(500).json({ error: 'Internal Server Error' });
  };
