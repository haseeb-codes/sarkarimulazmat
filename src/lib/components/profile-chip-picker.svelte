<script lang="ts">
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';

	let {
		id,
		name,
		label,
		description = '',
		placeholder = 'Type and press Enter',
		suggestions = [],
		items = $bindable<string[]>([]),
		disabled = false
	}: {
		id: string;
		name: string;
		label: string;
		description?: string;
		placeholder?: string;
		suggestions?: readonly string[];
		items?: string[];
		disabled?: boolean;
	} = $props();

	let draft = $state('');

	function hasItem(value: string): boolean {
		const key = value.trim().toLowerCase();
		return items.some((entry) => entry.toLowerCase() === key);
	}

	function addValue(raw: string) {
		const value = raw.trim();
		if (!value) return;
		if (hasItem(value)) {
			draft = '';
			return;
		}
		items = [...items, value];
		draft = '';
	}

	function toggleSuggestion(suggestion: string) {
		if (disabled) return;
		if (hasItem(suggestion)) {
			const key = suggestion.toLowerCase();
			items = items.filter((entry) => entry.toLowerCase() !== key);
		} else {
			items = [...items, suggestion];
		}
	}

	function removeAt(index: number) {
		items = items.filter((_, i) => i !== index);
	}

	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			event.preventDefault();
			addValue(draft);
		}
	}
</script>

<div class="space-y-2">
	<Label for={id}>{label}</Label>
	{#if description}
		<p class="text-xs text-muted-foreground">{description}</p>
	{/if}

	{#if suggestions.length > 0}
		<div class="flex flex-wrap gap-1.5">
			{#each suggestions as suggestion (suggestion)}
				{@const selected = hasItem(suggestion)}
				<button
					type="button"
					{disabled}
					aria-pressed={selected}
					onclick={() => toggleSuggestion(suggestion)}
					class="rounded-full border px-2.5 py-0.5 text-xs transition-colors disabled:opacity-50 {selected
						? 'border-primary bg-primary text-primary-foreground'
						: 'border-border bg-background text-foreground hover:bg-muted'}"
				>
					{suggestion}
				</button>
			{/each}
		</div>
	{/if}

	<div class="flex gap-2">
		<Input
			{id}
			type="text"
			autocomplete="off"
			{placeholder}
			bind:value={draft}
			onkeydown={onKeydown}
			{disabled}
		/>
		<Button type="button" variant="secondary" onclick={() => addValue(draft)} {disabled}>
			Add
		</Button>
	</div>

	{#if items.length > 0}
		<div class="flex flex-wrap gap-1.5 pt-1">
			{#each items as item, index (item + index)}
				<Badge variant="secondary" class="gap-1 pr-1">
					{item}
					<button
						type="button"
						class="rounded-sm px-1 text-muted-foreground hover:text-foreground"
						aria-label="Remove {item}"
						onclick={() => removeAt(index)}
						{disabled}
					>
						×
					</button>
				</Badge>
			{/each}
		</div>
	{/if}

	{#each items as item (item)}
		<input type="hidden" {name} value={item} />
	{/each}
</div>
