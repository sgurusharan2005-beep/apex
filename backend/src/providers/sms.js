/**
 * SMS providers behind one interface: send({ to, body, code }) → Promise<void>
 *
 *   SMS_PROVIDER=console   dev: prints the message to the log
 *   SMS_PROVIDER=memory    tests: keeps messages in `outbox`
 *   SMS_PROVIDER=onscreen  no SMS: /v1/auth/otp returns the code and the app shows it.
 *                          Proves nothing about owning the number; use until an SMS provider is set up.
 *   SMS_PROVIDER=twilio    Twilio REST API (global)
 *   SMS_PROVIDER=msg91     MSG91 OTP flow (India, DLT-registered template)
 *   SMS_PROVIDER=sns       AWS SNS (uses the IAM role on ECS/EKS/EC2/Lambda)
 *
 * Adding a provider = one more case here; nothing else changes.
 * `to` is E.164 digits without "+" (e.g. 919876543210).
 */
import { maskPhone } from '../lib/logger.js';

async function postForm(url, form, headers) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(form) });
  if (!res.ok) throw new Error(`SMS provider HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

export function createSmsProvider(smsConfig, logger) {
  switch (smsConfig.provider) {
    case 'console':
      return {
        name: 'console',
        async send({ to, body }) {
          logger.warn('DEV SMS (not sent)', { to: maskPhone(to), body });
        }
      };

    case 'onscreen':
      return {
        name: 'onscreen',
        onscreen: true,
        async send() {}
      };

    case 'memory': {
      const outbox = [];
      return {
        name: 'memory',
        outbox,
        async send(msg) {
          outbox.push({ ...msg, at: Date.now() });
        }
      };
    }

    case 'twilio': {
      const t = smsConfig.twilio;
      const auth = 'Basic ' + Buffer.from(`${t.accountSid}:${t.authToken}`).toString('base64');
      return {
        name: 'twilio',
        async send({ to, body }) {
          const form = { To: `+${to}`, Body: body };
          if (t.messagingServiceSid) form.MessagingServiceSid = t.messagingServiceSid;
          else form.From = t.from;
          await postForm(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(t.accountSid)}/Messages.json`, form, { Authorization: auth });
        }
      };
    }

    case 'msg91': {
      const m = smsConfig.msg91;
      return {
        name: 'msg91',
        async send({ to, code }) {
          // We generate and verify the code ourselves; MSG91 only delivers it via the DLT template (##OTP##).
          const url = `https://control.msg91.com/api/v5/otp?template_id=${encodeURIComponent(m.templateId)}&mobile=${encodeURIComponent(to)}&otp=${encodeURIComponent(code)}`;
          const res = await fetch(url, { method: 'POST', headers: { authkey: m.authKey, 'Content-Type': 'application/json' }, body: '{}' });
          const json = await res.json().catch(() => ({}));
          if (!res.ok || json.type === 'error') throw new Error(`MSG91: ${json.message || res.status}`);
        }
      };
    }

    case 'sns': {
      let client;
      return {
        name: 'sns',
        async send({ to, body }) {
          // Lazy so the AWS SDK only loads when SNS is actually selected
          const { SNSClient, PublishCommand } = await import('@aws-sdk/client-sns');
          client ||= new SNSClient({ region: smsConfig.sns.region });
          await client.send(
            new PublishCommand({
              PhoneNumber: `+${to}`,
              Message: body,
              MessageAttributes: {
                'AWS.SNS.SMS.SMSType': { DataType: 'String', StringValue: 'Transactional' },
                'AWS.SNS.SMS.SenderID': { DataType: 'String', StringValue: smsConfig.senderName.slice(0, 11) }
              }
            })
          );
        }
      };
    }

    default:
      throw new Error(`Unknown SMS_PROVIDER "${smsConfig.provider}"`);
  }
}
