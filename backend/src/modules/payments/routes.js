/**
 *   GET  /v1/payments/config                    public: is online payment on, which gateway, public key
 *   POST /v1/payments/checkout  {booking_id}     player: start/resume checkout for a held booking
 *   POST /v1/payments/:id/verify {...}           player: back from the gateway, confirm server-side
 *   GET  /v1/payments/:id                        player: payment + booking status
 *   POST /v1/payments/webhook/:provider          gateway → API (raw body, signature checked)
 *   POST /v1/payments/:id/refund {amount_minor?, reason}   admin (finance.refund)
 *   POST /v1/payments/:id/mock-complete {outcome}          dev/test only, PAYMENT_PROVIDER=mock
 *
 * The webhook needs the exact raw bytes for its signature, so this router is
 * mounted BEFORE the JSON body parser and parses JSON itself for other routes.
 */
import express from 'express';
import { requireUser, wrap, limiter } from '../../middleware/index.js';

export function paymentRoutes({ payments }) {
  const r = express.Router();

  r.post('/webhook/:provider', express.raw({ type: () => true, limit: '1mb' }), wrap(async (req, res) => {
    res.json(await payments.webhook(req.params.provider, Buffer.isBuffer(req.body) ? req.body : Buffer.from(''), req.headers));
  }));

  r.use(express.json({ limit: '64kb' }));
  r.get('/config', (req, res) => res.json(payments.publicConfig()));
  r.post('/checkout', requireUser, limiter({ windowSeconds: 60, max: 20, keyPrefix: 'pay-co:' }), wrap(async (req, res) => {
    res.json(await payments.checkout(req.claims, req.body?.booking_id));
  }));
  r.get('/:id', requireUser, wrap(async (req, res) => res.json(await payments.status(req.claims, req.params.id))));
  r.post('/:id/verify', requireUser, limiter({ windowSeconds: 60, max: 30, keyPrefix: 'pay-vf:' }), wrap(async (req, res) => {
    res.json(await payments.verify(req.claims, req.params.id, req.body || {}));
  }));
  r.post('/:id/refund', requireUser, limiter({ windowSeconds: 60, max: 20, keyPrefix: 'pay-rf:' }), wrap(async (req, res) => {
    res.json(await payments.refund(req.claims, req.params.id, req.body || {}));
  }));
  r.post('/:id/mock-complete', requireUser, wrap(async (req, res) => {
    res.json(await payments.mockComplete(req.claims, req.params.id, req.body?.outcome === 'failed' ? 'failed' : 'paid'));
  }));
  return r;
}
