/**
 * Read the app's build info once at startup, after the forwarded
 * `app:get-build-info` channel is registered, so crash UI that cannot wait
 * (the +error page) already shows the build commit.
 */
import { loadBuildInfo } from '$lib/utils/build-info';

void loadBuildInfo();
