<script lang="ts">
  /**
   * McpIcon - Icon component for MCP server presets
   *
   * Uses Simple Icons CDN for brand logos with fallback to initials.
   * Icons are displayed at full opacity.
   */
  import {
    faServer,
    faBrain,
    faDatabase,
    faCloud,
    faCog,
    faMagnifyingGlass,
    faGlobe,
  } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import SentryIcon from '$lib/components/icons/SentryIcon.svelte';
  import linearDark from '../../../../assets/logos/linear-dark.svg?url';

  interface Props {
    iconName: string;
    label: string;
    size?: number;
    class?: string;
  }

  let { iconName, label, size = 20, class: className = '' }: Props = $props();

  const normalizedIcon = $derived(iconName.toLowerCase());

  // Map icon names to Simple Icons slugs (case-sensitive)
  const simpleIconsMap: Record<string, string> = {
    redis: 'redis',
    mongodb: 'mongodb',
    circleci: 'circleci',
    vercel: 'vercel',
    railway: 'railway',
    convex: 'convex',
    snowflake: 'snowflake',
    figma: 'figma',
    github: 'github',
    notion: 'notion',
    atlassian: 'atlassian',
    supabase: 'supabase',
    cloudflare: 'cloudflare',
    posthog: 'posthog',
    neon: 'neon',
  };

  // Map specific icon names to custom image URLs (for icons that need color)
  const customIconUrls: Record<string, string> = {
    figma:
      'https://upload.wikimedia.org/wikipedia/commons/thumb/3/33/Figma-logo.svg/960px-Figma-logo.svg.png',
  };

  // Map icon names to inline SVG strings (for icons that need custom rendering)
  const customIconSvgs: Record<string, string> = {
    context7:
      '<svg width="28" height="28" viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M24 0C26.2091 0 28 1.79086 28 4V24C28 26.2091 26.2091 28 24 28H4C1.79086 28 0 26.2091 0 24V4C0 1.79086 1.79086 0 4 0H24ZM8.58008 15.2559C8.58008 17.8621 7.95482 19.3557 6.33398 21.1885V22.7783H11.6309V21.1045H8.17773C9.66098 19.3776 10.5723 17.5019 10.5723 15.2559H8.58008ZM17.4268 15.2559C17.4268 17.5019 18.338 19.3776 19.8213 21.1045H16.3672V22.7783H21.6641V21.1885C20.0433 19.3558 19.4189 17.862 19.4189 15.2559H17.4268ZM6.33398 6.80957C7.95495 8.64244 8.58008 10.137 8.58008 12.7432H10.5713C10.5713 10.4972 9.66094 8.62143 8.17773 6.89453H11.6309V5.2207H6.33398V6.80957ZM16.3672 5.2207V6.89453H19.8213C18.338 8.62145 17.4268 10.4972 17.4268 12.7432H19.4189C19.4189 10.137 20.0432 8.64242 21.6641 6.80957V5.2207H16.3672Z" fill="black"/></svg>',
    playwright:
      '<svg width="400" height="400" viewBox="0 0 400 400" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M136.444 221.556C123.558 225.213 115.104 231.625 109.535 238.032C114.869 233.364 122.014 229.08 131.652 226.348C141.51 223.554 149.92 223.574 156.869 224.915V219.481C150.941 218.939 144.145 219.371 136.444 221.556ZM108.946 175.876L61.0895 188.484C61.0895 188.484 61.9617 189.716 63.5767 191.36L104.153 180.668C104.153 180.668 103.578 188.077 98.5847 194.705C108.03 187.559 108.946 175.876 108.946 175.876ZM149.005 288.347C81.6582 306.486 46.0272 228.438 35.2396 187.928C30.2556 169.229 28.0799 155.067 27.5 145.928C27.4377 144.979 27.4665 144.179 27.5336 143.446C24.04 143.657 22.3674 145.473 22.7077 150.721C23.2876 159.855 25.4633 174.016 30.4473 192.721C41.2301 233.225 76.8659 311.273 144.213 293.134C158.872 289.185 169.885 281.992 178.152 272.81C170.532 279.692 160.995 285.112 149.005 288.347ZM161.661 128.11V132.903H188.077C187.535 131.206 186.989 129.677 186.447 128.11H161.661Z" fill="#2D4552"/><path d="M193.981 167.584C205.861 170.958 212.144 179.287 215.465 186.658L228.711 190.42C228.711 190.42 226.904 164.623 203.57 157.995C181.741 151.793 168.308 170.124 166.674 172.496C173.024 167.972 182.297 164.268 193.981 167.584ZM299.422 186.777C277.573 180.547 264.145 198.916 262.535 201.255C268.89 196.736 278.158 193.031 289.837 196.362C301.698 199.741 307.976 208.06 311.307 215.436L324.572 219.212C324.572 219.212 322.736 193.41 299.422 186.777ZM286.262 254.795L176.072 223.99C176.072 223.99 177.265 230.038 181.842 237.869L274.617 263.805C282.255 259.386 286.262 254.795 286.262 254.795ZM209.867 321.102C122.618 297.71 133.166 186.543 147.284 133.865C153.097 112.156 159.073 96.0203 164.029 85.204C161.072 84.5953 158.623 86.1529 156.203 91.0746C150.941 101.747 144.212 119.124 137.7 143.45C123.586 196.127 113.038 307.29 200.283 330.682C241.406 341.699 273.442 324.955 297.323 298.659C274.655 319.19 245.714 330.701 209.867 321.102Z" fill="#2D4552"/><path d="M161.661 262.296V239.863L99.3324 257.537C99.3324 257.537 103.938 230.777 136.444 221.556C146.302 218.762 154.713 218.781 161.661 220.123V128.11H192.869C189.471 117.61 186.184 109.526 183.423 103.909C178.856 94.612 174.174 100.775 163.545 109.665C156.059 115.919 137.139 129.261 108.668 136.933C80.1966 144.61 57.179 142.574 47.5752 140.911C33.9601 138.562 26.8387 135.572 27.5049 145.928C28.0847 155.062 30.2605 169.224 35.2445 187.928C46.0272 228.433 81.663 306.481 149.01 288.342C166.602 283.602 179.019 274.233 187.626 262.291H161.661V262.296ZM61.0848 188.484L108.946 175.876C108.946 175.876 107.551 194.288 89.6087 199.018C71.6614 203.743 61.0848 188.484 61.0848 188.484Z" fill="#E2574C"/><path d="M341.786 129.174C329.345 131.355 299.498 134.072 262.612 124.185C225.716 114.304 201.236 97.0224 191.537 88.8994C177.788 77.3834 171.74 69.3802 165.788 81.4857C160.526 92.163 153.797 109.54 147.284 133.866C133.171 186.543 122.623 297.706 209.867 321.098C297.093 344.47 343.53 242.92 357.644 190.238C364.157 165.917 367.013 147.5 367.799 135.625C368.695 122.173 359.455 126.078 341.786 129.174ZM166.497 172.756C166.497 172.756 180.246 151.372 203.565 158C226.899 164.628 228.706 190.425 228.706 190.425L166.497 172.756ZM223.42 268.713C182.403 256.698 176.077 223.99 176.077 223.99L286.262 254.796C286.262 254.791 264.021 280.578 223.42 268.713ZM262.377 201.495C262.377 201.495 276.107 180.126 299.422 186.773C322.736 193.411 324.572 219.208 324.572 219.208L262.377 201.495Z" fill="#2EAD33"/><path d="M139.88 246.04L99.3324 257.532C99.3324 257.532 103.737 232.44 133.607 222.496L110.647 136.33L108.663 136.933C80.1918 144.611 57.1742 142.574 47.5704 140.911C33.9554 138.563 26.834 135.572 27.5001 145.929C28.08 155.063 30.2557 169.224 35.2397 187.929C46.0225 228.433 81.6583 306.481 149.005 288.342L150.989 287.719L139.88 246.04ZM61.0848 188.485L108.946 175.876C108.946 175.876 107.551 194.288 89.6087 199.018C71.6615 203.743 61.0848 188.485 61.0848 188.485Z" fill="#D65348"/><path d="M225.27 269.163L223.415 268.712C182.398 256.698 176.072 223.99 176.072 223.99L232.89 239.872L262.971 124.281L262.607 124.185C225.711 114.304 201.232 97.0224 191.532 88.8994C177.783 77.3834 171.735 69.3802 165.783 81.4857C160.526 92.163 153.797 109.54 147.284 133.866C133.171 186.543 122.623 297.706 209.867 321.097L211.655 321.5L225.27 269.163ZM166.497 172.756C166.497 172.756 180.246 151.372 203.565 158C226.899 164.628 228.706 190.425 228.706 190.425L166.497 172.756Z" fill="#1D8D22"/><path d="M141.946 245.451L131.072 248.537C133.641 263.019 138.169 276.917 145.276 289.195C146.513 288.922 147.74 288.687 149 288.342C152.302 287.451 155.364 286.348 158.312 285.145C150.371 273.361 145.118 259.789 141.946 245.451ZM137.7 143.451C132.112 164.307 127.113 194.326 128.489 224.436C130.952 223.367 133.554 222.371 136.444 221.551L138.457 221.101C136.003 188.939 141.308 156.165 147.284 133.866C148.799 128.225 150.318 122.978 151.832 118.085C149.393 119.637 146.767 121.228 143.776 122.867C141.759 129.093 139.722 135.898 137.7 143.451Z" fill="#C04B41"/></svg>',
    slack:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><path d="M27.255 80.719c0 7.33-5.978 13.317-13.309 13.317C6.616 94.036.63 88.049.63 80.719s5.987-13.317 13.317-13.317h13.309zm6.709 0c0-7.33 5.987-13.317 13.317-13.317s13.317 5.986 13.317 13.317v33.335c0 7.33-5.986 13.317-13.317 13.317-7.33 0-13.317-5.987-13.317-13.317zm0 0" fill="#de1c59"/><path d="M47.281 27.255c-7.33 0-13.317-5.978-13.317-13.309C33.964 6.616 39.951.63 47.281.63s13.317 5.987 13.317 13.317v13.309zm0 6.709c7.33 0 13.317 5.987 13.317 13.317s-5.986 13.317-13.317 13.317H13.946C6.616 60.598.63 54.612.63 47.281c0-7.33 5.987-13.317 13.317-13.317zm0 0" fill="#35c5f0"/><path d="M100.745 47.281c0-7.33 5.978-13.317 13.309-13.317 7.33 0 13.317 5.987 13.317 13.317s-5.987 13.317-13.317 13.317h-13.309zm-6.709 0c0 7.33-5.987 13.317-13.317 13.317s-13.317-5.986-13.317-13.317V13.946C67.402 6.616 73.388.63 80.719.63c7.33 0 13.317 5.987 13.317 13.317zm0 0" fill="#2eb57d"/><path d="M80.719 100.745c7.33 0 13.317 5.978 13.317 13.309 0 7.33-5.987 13.317-13.317 13.317s-13.317-5.987-13.317-13.317v-13.309zm0-6.709c-7.33 0-13.317-5.987-13.317-13.317s5.986-13.317 13.317-13.317h33.335c7.33 0 13.317 5.986 13.317 13.317 0 7.33-5.987 13.317-13.317 13.317zm0 0" fill="#ebb02e"/></svg>',
  };

  // Icons that should be inverted in dark mode (e.g., black or near-black monochrome logos)
  const invertInDarkMode = new Set([
    'context7',
    'github',
    'notion',
    'vercel',
    'posthog',
    'circleci',
    'railway',
  ]);

  // Map icon names to FontAwesome icons as fallback
  const faIconMap: Record<string, typeof faServer> = {
    brain: faBrain,
    server: faServer,
    database: faDatabase,
    cloud: faCloud,
    exa: faMagnifyingGlass,
    firecrawl: faGlobe,
    default: faCog,
  };

  // Get Simple Icons slug
  const simpleIconSlug = $derived(simpleIconsMap[normalizedIcon]);

  // Get FontAwesome icon fallback
  const faIcon = $derived(faIconMap[normalizedIcon] || faIconMap.default);

  // Get inline SVG if available
  const inlineSvg = $derived(customIconSvgs[normalizedIcon] || null);

  // Check if icon needs dark mode inversion
  const needsInvert = $derived(invertInDarkMode.has(normalizedIcon));

  // Image load state
  let imageLoaded = $state(false);
  let imageError = $state(false);

  // Icon URL - prefer custom URLs for colorful logos, then Simple Icons CDN
  const iconUrl = $derived(
    customIconUrls[normalizedIcon] ||
      (simpleIconSlug ? `https://cdn.simpleicons.org/${simpleIconSlug}` : null),
  );

  function handleLoad() {
    imageLoaded = true;
  }

  function handleError() {
    imageError = true;
  }
</script>

<div
  class="flex items-center justify-center shrink-0 {className}"
  style="width: {size}px; height: {size}px;"
>
  {#if normalizedIcon === 'linear'}
    <img src={linearDark} alt={label} class="w-full h-full object-contain dark:invert" />
  {:else if normalizedIcon === 'sentry'}
    <SentryIcon {size} class="text-foreground" />
  {:else if inlineSvg}
    <div
      class="w-full h-full flex items-center justify-center [&>svg]:w-full [&>svg]:h-full {needsInvert
        ? 'dark:invert'
        : ''}"
    >
      {@html inlineSvg}
    </div>
  {:else if iconUrl && !imageError}
    <img
      src={iconUrl}
      alt={label}
      class="w-full h-full object-contain {needsInvert ? 'dark:invert' : ''}"
      class:opacity-0={!imageLoaded}
      onload={handleLoad}
      onerror={handleError}
    />
    {#if !imageLoaded}
      <!-- Show initial while loading -->
      <span
        class="type-caption absolute text-subtle font-medium"
        style="font-size: {size * 0.45}px;"
      >
        {label.charAt(0)}
      </span>
    {/if}
  {:else if faIconMap[normalizedIcon]}
    <Fa icon={faIcon} class="text-ghost" style="font-size: {size * 0.7}px;" />
  {:else}
    <!-- Fallback to initial -->
    <span class="type-caption text-subtle font-medium" style="font-size: {size * 0.45}px;">
      {label.charAt(0)}
    </span>
  {/if}
</div>
