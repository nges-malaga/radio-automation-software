# Landing de OmniCaster

Página estática que se sirve con el Worker `omnicaster` de Cloudflare.

- `public/`: lo que se publica.
- `cloudflare.config.ts`: nombre y opciones del Worker.

```bash
npm install
npm run check    # prueba sin publicar
npm run deploy   # publica (pide iniciar sesión: npx cf auth login)
```

Para publicar sola desde GitHub (Workers Builds): rama `landing`, carpeta
raíz `sitio`, comando de despliegue `npm run deploy`.
