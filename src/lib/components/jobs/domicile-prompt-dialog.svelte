<script lang="ts">
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import type { DomicileRegionKey } from '$lib/domicile-regions';
	import { domicilePromptRegions } from '$lib/user-domicile';
	import MapPinnedIcon from '@lucide/svelte/icons/map-pinned';
	import MapPinIcon from '@lucide/svelte/icons/map-pin';
	import XIcon from '@lucide/svelte/icons/x';

	let {
		open = $bindable(false),
		onSelect,
		onSkip
	}: {
		open?: boolean;
		onSelect: (region: Exclude<DomicileRegionKey, 'any'>) => void;
		onSkip: () => void;
	} = $props();

	const regions = domicilePromptRegions();

	let pendingKey = $state<string | null>(null);

	function select(key: Exclude<DomicileRegionKey, 'any'>) {
		if (pendingKey) return;
		pendingKey = key;
		onSelect(key);
	}

	$effect(() => {
		if (!open) pendingKey = null;
	});
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="domicile-prompt gap-0 overflow-hidden p-0 sm:max-w-xl"
		showCloseButton={false}
		onInteractOutside={(e) => e.preventDefault()}
		onEscapeKeydown={(e) => e.preventDefault()}
	>
		<div class="domicile-prompt-hero relative isolate overflow-hidden px-6 pt-7 pb-6 sm:px-8 sm:pt-8">
			<div class="domicile-prompt-hero-glow" aria-hidden="true"></div>
			<div class="domicile-prompt-hero-grid" aria-hidden="true"></div>

			<Button
				type="button"
				variant="ghost"
				size="icon-sm"
				class="absolute top-3 right-3 z-10 text-muted-foreground hover:text-foreground"
				disabled={pendingKey !== null}
				aria-label="Close"
				onclick={onSkip}
			>
				<XIcon class="size-4" />
			</Button>

			<div class="relative flex flex-col items-center text-center">
				<div
					class="domicile-prompt-icon mb-4 flex size-14 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-md ring-4 ring-primary/15"
				>
					<MapPinnedIcon class="size-7" strokeWidth={1.75} />
				</div>
				<Dialog.Header class="items-center gap-2.5">
					<Dialog.Title class="text-balance text-xl font-semibold tracking-tight sm:text-2xl">
						Where is your domicile?
					</Dialog.Title>
					<Dialog.Description class="max-w-sm text-pretty text-sm leading-relaxed text-muted-foreground sm:text-[0.9375rem]">
						Pick your region and we’ll surface matching vacancies — plus every ad open to
						applicants from anywhere in Pakistan.
					</Dialog.Description>
				</Dialog.Header>
			</div>
		</div>

		<div class="space-y-5 px-5 pt-1 pb-5 sm:px-7 sm:pb-6">
			<div
				class="grid grid-cols-2 gap-2.5 sm:grid-cols-3"
				role="group"
				aria-label="Domicile regions"
			>
				{#each regions as region, i (region.key)}
					<button
						type="button"
						class="domicile-region-tile group"
						style="--tile-i: {i}"
						disabled={pendingKey !== null}
						aria-pressed={pendingKey === region.key}
						data-pending={pendingKey === region.key ? '' : undefined}
						onclick={() => select(region.key)}
					>
						<span
							class="flex size-8 shrink-0 items-center justify-center rounded-full bg-facet-domicile-bg text-facet-domicile transition-colors group-hover:bg-facet-domicile group-hover:text-white group-focus-visible:bg-facet-domicile group-focus-visible:text-white"
						>
							<MapPinIcon class="size-4" strokeWidth={2} />
						</span>
						<span class="min-w-0 truncate text-left text-sm font-semibold tracking-tight text-foreground">
							{region.label}
						</span>
					</button>
				{/each}
			</div>

			<div class="flex flex-col items-center gap-2 border-t border-border/70 pt-4">
				<p class="text-center text-xs text-muted-foreground">
					You can change this anytime from the filters panel.
				</p>
				<Button
					type="button"
					variant="ghost"
					class="h-9 text-muted-foreground hover:text-foreground"
					disabled={pendingKey !== null}
					onclick={onSkip}
				>
					Skip for now
				</Button>
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>

<style>
	.domicile-prompt-hero {
		background:
			radial-gradient(
				120% 90% at 50% -10%,
				color-mix(in oklch, var(--facet-domicile) 22%, transparent),
				transparent 55%
			),
			linear-gradient(
				165deg,
				color-mix(in oklch, var(--primary) 10%, var(--background)) 0%,
				color-mix(in oklch, var(--facet-domicile-bg) 70%, var(--background)) 48%,
				var(--background) 100%
			);
	}

	.domicile-prompt-hero-glow {
		pointer-events: none;
		position: absolute;
		inset: auto -20% -40% -20%;
		height: 70%;
		background: radial-gradient(
			closest-side,
			color-mix(in oklch, var(--primary) 16%, transparent),
			transparent 70%
		);
	}

	.domicile-prompt-hero-grid {
		pointer-events: none;
		position: absolute;
		inset: 0;
		opacity: 0.35;
		background-image:
			linear-gradient(
				to right,
				color-mix(in oklch, var(--facet-domicile) 18%, transparent) 1px,
				transparent 1px
			),
			linear-gradient(
				to bottom,
				color-mix(in oklch, var(--facet-domicile) 18%, transparent) 1px,
				transparent 1px
			);
		background-size: 22px 22px;
		mask-image: linear-gradient(to bottom, black 20%, transparent 92%);
	}

	.domicile-prompt-icon {
		animation: domicile-icon-in 520ms cubic-bezier(0.22, 1, 0.36, 1) both;
	}

	:global(.domicile-prompt) :global([data-slot='dialog-title']),
	:global(.domicile-prompt) :global([data-slot='dialog-description']) {
		animation: domicile-copy-in 480ms cubic-bezier(0.22, 1, 0.36, 1) both;
	}

	:global(.domicile-prompt) :global([data-slot='dialog-description']) {
		animation-delay: 60ms;
	}

	.domicile-region-tile {
		display: flex;
		align-items: center;
		gap: 0.7rem;
		min-height: 3.65rem;
		padding: 0.7rem 0.8rem;
		border-radius: 0.85rem;
		border: 1px solid color-mix(in oklch, var(--border) 88%, var(--facet-domicile));
		background: color-mix(in oklch, var(--card) 92%, var(--facet-domicile-bg));
		box-shadow: 0 1px 0 color-mix(in oklch, var(--foreground) 4%, transparent);
		text-align: left;
		cursor: pointer;
		transition:
			transform 160ms ease,
			border-color 160ms ease,
			background-color 160ms ease,
			box-shadow 160ms ease;
		animation: domicile-tile-in 420ms cubic-bezier(0.22, 1, 0.36, 1) both;
		animation-delay: calc(90ms + var(--tile-i, 0) * 28ms);
	}

	.domicile-region-tile:hover:not(:disabled) {
		transform: translateY(-2px);
		border-color: color-mix(in oklch, var(--facet-domicile) 55%, var(--border));
		background: var(--facet-domicile-bg);
		box-shadow:
			0 8px 18px -12px color-mix(in oklch, var(--facet-domicile) 55%, transparent),
			0 0 0 1px color-mix(in oklch, var(--facet-domicile) 18%, transparent);
	}

	.domicile-region-tile:focus-visible {
		outline: none;
		border-color: var(--facet-domicile);
		box-shadow:
			0 0 0 3px color-mix(in oklch, var(--facet-domicile) 28%, transparent),
			0 8px 18px -12px color-mix(in oklch, var(--facet-domicile) 45%, transparent);
	}

	.domicile-region-tile:active:not(:disabled) {
		transform: translateY(0);
	}

	.domicile-region-tile:disabled {
		cursor: wait;
		opacity: 0.55;
	}

	.domicile-region-tile[data-pending] {
		opacity: 1;
		border-color: var(--facet-domicile);
		background: var(--facet-domicile-bg);
		box-shadow: 0 0 0 3px color-mix(in oklch, var(--facet-domicile) 22%, transparent);
	}

	@keyframes domicile-icon-in {
		from {
			opacity: 0;
			transform: translateY(10px) scale(0.88);
		}
		to {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
	}

	@keyframes domicile-copy-in {
		from {
			opacity: 0;
			transform: translateY(8px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@keyframes domicile-tile-in {
		from {
			opacity: 0;
			transform: translateY(12px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.domicile-prompt-icon,
		:global(.domicile-prompt) :global([data-slot='dialog-title']),
		:global(.domicile-prompt) :global([data-slot='dialog-description']),
		.domicile-region-tile {
			animation: none;
		}

		.domicile-region-tile:hover:not(:disabled) {
			transform: none;
		}
	}
</style>
