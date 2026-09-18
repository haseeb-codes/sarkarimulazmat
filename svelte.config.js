// import adapter from '@sveltejs/adapter-vercel';

// export default {
// 	kit: {
// 		adapter: adapter()
// 	}
// };

// svelte.config.js
import adapter from '@sveltejs/adapter-cloudflare';

export default {
  kit: { adapter: adapter() }
};