import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';

/**
 * Resolve o perfil de implantação de forma fail-safe.
 * Somente 'public' habilita artefatos e metadados de indexação pública;
 * qualquer outro valor (ausente, vazio, 'onnet' ou inválido) assume 'onnet'.
 *
 * @param {string | undefined} envProfile
 * @param {string | undefined} viteMode
 * @returns {'public' | 'onnet'}
 */
export function resolveDeployProfile(
  envProfile = process.env.TESTAI_DEPLOY_PROFILE,
  viteMode = '',
) {
  if (typeof envProfile === 'string' && envProfile.trim().length > 0) {
    return envProfile.trim().toLowerCase() === 'public' ? 'public' : 'onnet';
  }
  if (typeof viteMode === 'string' && viteMode.trim().toLowerCase() === 'public') {
    return 'public';
  }
  return 'onnet';
}

const ONNET_ROBOTS_TXT = 'User-agent: *\nDisallow: /\n';

/**
 * Plugin Vite para separar estritamente os artefatos de SEO do perfil `public`
 * dos artefatos do perfil `onnet` (Docker ISP).
 *
 * @param {'public' | 'onnet'} profile
 */
export function createTestAiSeoPlugin(profile) {
  let outDir = 'dist';
  let command = 'build';

  return {
    name: 'testai-deploy-profile-seo',
    configResolved(resolvedConfig) {
      outDir = resolvedConfig.build?.outDir || 'dist';
      command = resolvedConfig.command || 'build';
    },
    transformIndexHtml(html) {
      if (command === 'build' && profile !== 'public') {
        return html.replace(
          /\s*<!-- testai:public-seo-start -->[\s\S]*?<!-- testai:public-seo-end -->/,
          '',
        );
      }
      return html;
    },
    closeBundle() {
      if (command !== 'build' || profile === 'public') {
        return;
      }

      const resolvedOut = path.resolve(outDir);
      fs.writeFileSync(path.join(resolvedOut, 'robots.txt'), ONNET_ROBOTS_TXT, 'utf8');
      fs.rmSync(path.join(resolvedOut, 'sitemap.xml'), { force: true });
      fs.rmSync(path.join(resolvedOut, 'og-cover.png'), { force: true });
    },
  };
}

export default defineConfig(({ mode }) => {
  const profile = resolveDeployProfile(process.env.TESTAI_DEPLOY_PROFILE, mode);
  return {
    base: './',
    plugins: [createTestAiSeoPlugin(profile)],
  };
});
