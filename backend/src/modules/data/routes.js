/**
 * /v1/db/query   POST <query>          → { data, count }
 * /v1/rpc/:name  POST { ...namedArgs } → { data }
 *
 * Both run as the caller under Row Level Security (see db/pool.js).
 */
import express from 'express';
import { wrap } from '../../middleware/index.js';

export function dataRoutes({ data }) {
  const r = express.Router();

  r.post('/db/query', wrap(async (req, res) => {
    res.json(await data.query(req.claims, req.body));
  }));

  r.post('/rpc/:name', wrap(async (req, res) => {
    res.json({ data: await data.rpc(req.claims, req.params.name, req.body || {}) });
  }));

  return r;
}
