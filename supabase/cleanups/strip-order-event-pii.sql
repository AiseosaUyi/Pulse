-- One-off: remove customer data from order_events rows written before the
-- orders webhook stopped storing it. Older rows kept the whole webhook body
-- under meta.raw, including customer.email and customer.phone. This keeps
-- the body and replaces `customer` with which identifiers were present.
-- Not a migration. Paste into the SQL Editor and run once. Safe to re-run.

update order_events
set meta = jsonb_set(
  meta #- '{raw,customer}',
  '{raw,customer_signals}',
  jsonb_build_object(
    'email', coalesce(meta #>> '{raw,customer,email}', '') <> '',
    'phone', coalesce(meta #>> '{raw,customer,phone}', '') <> '',
    'ip', coalesce(meta #>> '{raw,customer,ip}', '') <> '',
    'user_agent', coalesce(meta #>> '{raw,customer,user_agent}', '') <> '',
    'fbc', coalesce(meta #>> '{raw,customer,fbc}', '') <> '',
    'fbp', coalesce(meta #>> '{raw,customer,fbp}', '') <> ''
  )
)
where meta ? 'raw'
  and jsonb_typeof(meta -> 'raw') = 'object'
  and (meta -> 'raw') ? 'customer';

-- Top-level PII keys some senders put outside `customer`.
update order_events
set meta = meta #- '{raw,email}' #- '{raw,phone}' #- '{raw,customer_email}' #- '{raw,customer_phone}'
            #- '{raw,name}' #- '{raw,customer_name}' #- '{raw,address}' #- '{raw,ip}' #- '{raw,user_agent}'
where meta ? 'raw'
  and jsonb_typeof(meta -> 'raw') = 'object'
  and (meta -> 'raw') ?| array['email', 'phone', 'customer_email', 'customer_phone', 'name', 'customer_name', 'address', 'ip', 'user_agent'];
