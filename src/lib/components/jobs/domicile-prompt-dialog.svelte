<script lang="ts">
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import type { DomicileRegionKey } from '$lib/domicile-regions';
	import { domicilePromptRegions } from '$lib/user-domicile';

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
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="sm:max-w-lg"
		showCloseButton={false}
		onInteractOutside={(e) => e.preventDefault()}
		onEscapeKeydown={(e) => e.preventDefault()}
	>
		<Dialog.Header>
			<Dialog.Title>Where is your domicile?</Dialog.Title>
			<Dialog.Description>
				We'll show jobs open to your domicile, plus ads that accept applicants from any region.
			</Dialog.Description>
		</Dialog.Header>

		<div class="grid grid-cols-2 gap-2 sm:grid-cols-3">
			{#each regions as region (region.key)}
				<Button
					type="button"
					variant="outline"
					class="h-auto justify-center px-3 py-2.5 text-sm font-medium"
					onclick={() => onSelect(region.key)}
				>
					{region.label}
				</Button>
			{/each}
		</div>

		<Dialog.Footer class="sm:justify-center">
			<Button type="button" variant="ghost" class="text-muted-foreground" onclick={onSkip}>
				Skip for now
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
