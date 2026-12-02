# Biolio

Biolio gives a creator one public URL for a portfolio, social links, external videos, collaborations, articles and business inquiries. Visitors can browse and contact a published creator without an account.

## Run locally

Use pnpm in this directory. Configure the project’s Supabase and Cloudinary environment variables in `.env.local` using `.env.example` as a reference. Set `NEXT_PUBLIC_SITE_URL` to the local origin for local use and to the public HTTPS origin on the deployed server. `NEXT_PUBLIC_APP_URL` is also supported. The Supabase service-role key and Cloudinary API secret belong on the server.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [the local application](http://localhost:3000). To serve a production build locally, run `pnpm build` followed by `pnpm start`.

## Publish a portfolio

1. Sign in, choose a handle and open **Website studio**. Choose Sunday Studio, Night Signal or Sticker Club.
2. Add content. Upload in a specific field to attach a profile photo, cover, gallery image, collaboration logo or journal image. For an existing upload, open **Media library**, choose **Place on site**, and select its placement in the editor. Add videos by pasting public links.
3. Preview the draft and select **Publish**. Use **Copy link** to share the confirmed public URL. A visitor opening a draft-only handle sees a 404.
4. Later edits stay in your draft until the next publication. **Unpublish** takes the public site offline. Business inquiries appear in **Inquiry inbox**.

## Pilot and verification

Creator portfolios are free during the pilot. Instagram Auto DM and new payment transactions are paused. Existing payment records remain available to authorized accounts.

Run `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` to check the application. The SQL fixtures in `supabase/tests/` verify workspace isolation and the publication lifecycle inside transactions that roll back. Database changes are forward migrations in `supabase/migrations/`. Check the linked project’s migration history before applying any migration manually.
