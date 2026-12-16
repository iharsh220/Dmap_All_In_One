# D-Map maintenance page

Upload the three files to the production project's deploy/nginx directory. The Nginx worker needs search permission on every parent directory and read access to the HTML. Keep configuration includes under administrator control. Run on the server

```sh
cd /home/alembicdigilabs/Projects/Divisions/Digilabs/DMAP_V2.0/deploy/nginx || exit 1
namei -l "$PWD/dmap-maintenance.html"
sudo install -d -m 755 /etc/nginx/dmap
sudo install -m 644 dmap-page.conf dmap-fallback.conf /etc/nginx/dmap/
```

Back up the active HTTPS virtual host outside the included configuration directories. Add the two includes shown below to the existing blocks. Keep all existing proxy and WebSocket settings.

```nginx
server {
    # Existing HTTPS settings for alembicdigilabs.in
    include /etc/nginx/dmap/dmap-page.conf;

    location /digilabs/ {
        # Keep other routes unchanged
        location /digilabs/dmap/v2.0 {
            include /etc/nginx/dmap/dmap-fallback.conf;
            # Existing proxy_pass and headers remain here
        }
    }
}
```

All matching requests including API paths in this location get HTML on 502, 503 or 504. Review inherited error_page rules and add_header directives before reload. Location-level rules can replace inherited ones. Preserve required headers in the internal location and check that any Content-Security-Policy allows the inline stylesheet.

```sh
sudo nginx -t && sudo systemctl reload nginx
curl -i https://alembicdigilabs.in/digilabs/dmap/v2.0/
```

During downtime expect HTTP 503, Cache-Control no-store, Retry-After 120 and the D-Map HTML. After recovery repeat the request and verify the usual app or login redirect. No config change is needed on recovery.

The page reloads itself every 60 s (meta refresh, no script), so people land back in D-Map once it is up.

To roll back, remove both include lines and repeat the configuration test and reload.
