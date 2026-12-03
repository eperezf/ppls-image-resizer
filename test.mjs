// Runs event.json against the real bucket (npm start).
import { handler } from './index.mjs';
import event from './event.json' with { type: 'json' };

console.log(await handler({ ...event, headers: { 'x-resizer-secret': process.env.TRIGGER_SECRET } }));
