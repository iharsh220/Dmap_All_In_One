-- =====================================================================
-- D-Map 0.117.0 (item 166): "Help required" in the side menu. For a database ALREADY IN USE.
-- Run it AFTER 2026-12-23_legacy_closed.sql. phpMyAdmin > Import (or the SQL tab). Safe to run more than once.
-- It ADDS: 1 setting help.contacts (the message, no people yet). Then in D-Map, as admin: side menu > Help required >
-- Pick people: choose Kiran, Gautam, Harsh from the Digilabs users; their details come from their user record. A second run keeps what you saved.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.tenant_settings (tenant_id, setting_key, setting_value, description) VALUES
 (1, 'help.contacts', '{"message": "Facing an issue with D-Map? Please contact us. We are happy to help.", "userIds": []}', 'Item 166: "Help required" popup: message + the Digilabs users to contact (the admin picks them in the popup)');

-- CHECK: expect setting = 1, people = 0 (or the number you picked)
SELECT
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tenant_settings WHERE tenant_id = 1 AND setting_key = 'help.contacts') AS setting,
  (SELECT JSON_LENGTH(setting_value, '$.userIds') FROM alembicdigilabs_Digi_dmap_revamp.tenant_settings WHERE tenant_id = 1 AND setting_key = 'help.contacts') AS people;
