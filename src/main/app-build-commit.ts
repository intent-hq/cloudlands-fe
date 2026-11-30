interface GeneratedBuildConfigModule {
  BUILD_CONFIG: { GIT_COMMIT_HASH: string };
}

const BUILD_CONFIG_MODULE_PATH = './build-config.generated.js';

/** Frontend source commit embedded at build time; '' when unavailable. */
export const APP_BUILD_COMMIT: string = await import(/* @vite-ignore */ BUILD_CONFIG_MODULE_PATH)
  .then((generated) => (generated as GeneratedBuildConfigModule).BUILD_CONFIG.GIT_COMMIT_HASH)
  // The generated module is deliberately absent from clean source checkouts.
  // Production and development entry points generate it before compiling.
  .catch(() => '');
