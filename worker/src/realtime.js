import { createClient } from '@supabase/supabase-js';
import config from './config.js';
import { processNotification, sweep } from './queue.js';

let supabase = null;
let channel = null;
let sweepTimer = null;

export function initRealtime() {
  supabase = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: { persistSession: false },
  });

  channel = supabase
    .channel('whatssup-notifications')
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'notifications' },
      (payload) => {
        const id = payload?.new?.id;
        if (id) {
          processNotification(Number(id)).catch((err) =>
            console.error('[realtime] process failed:', err.message || err),
          );
        }
      },
    )
    .subscribe((status) => {
      console.log('[realtime] subscription status:', status);
      if (status === 'SUBSCRIBED') {
        sweep().catch((err) => console.error('[realtime] catch-up sweep failed:', err.message));
      }
    });

  sweepTimer = setInterval(() => {
    sweep().catch((err) => console.error('[realtime] safety sweep failed:', err.message || err));
  }, config.queueSweepMs);
}

export async function shutdownRealtime() {
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
  if (channel) {
    try {
      await supabase.removeChannel(channel);
    } catch {
      /* ignore */
    }
  }
  channel = null;
  if (supabase) {
    try {
      await supabase.removeAllChannels();
    } catch {
      /* ignore */
    }
  }
}