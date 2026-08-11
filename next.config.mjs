/** @type {import('next').NextConfig} */
export default {
  serverExternalPackages: ['pdf-lib'],
  // Emits .next/standalone with only the files the server actually needs —
  // this is what the Dockerfile copies.
  output: 'standalone',
};
