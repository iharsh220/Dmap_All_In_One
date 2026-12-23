-- =====================================================================
-- D-Map 0.117.0 (item 166): "Help required" in the side menu. For a database ALREADY IN USE.
-- Run it AFTER 2026-12-23_legacy_closed.sql. phpMyAdmin > Import (or the SQL tab). Safe to run more than once.
-- It ADDS: 1 setting help.contacts (names only: Kiran, Gautam, Harsh). Fill in the email / phone / WhatsApp in D-Map:
-- side menu > Help required > Edit contacts (admin). A second run keeps what you saved.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.tenant_settings (tenant_id, setting_key, setting_value, description) VALUES
 (1, 'help.contacts', '{"message": "Facing an issue with D-Map? Please contact us. We are happy to help.", "contacts": [{"name": "Kiran", "role": "Manager", "email": "", "phone": "", "whatsapp": ""}, {"name": "Gautam", "role": "", "email": "", "phone": "", "whatsapp": ""}, {"name": "Harsh", "role": "", "email": "", "phone": "", "whatsapp": ""}]}', 'Item 166: "Help required" popup: message + people to contact for a D-Map issue (admin edits it in the popup)');

-- CHECK: expect setting = 1, people = 3 (or the number you saved)
SELECT
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tenant_settings WHERE tenant_id = 1 AND setting_key = 'help.contacts') AS setting,
  (SELECT JSON_LENGTH(setting_value, '$.contacts') FROM alembicdigilabs_Digi_dmap_revamp.tenant_settings WHERE tenant_id = 1 AND setting_key = 'help.contacts') AS people;
