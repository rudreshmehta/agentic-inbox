import { Button } from "@cloudflare/kumo";
import { PaperclipIcon, XIcon } from "@phosphor-icons/react";
import { useRef } from "react";
import { formatBytes } from "~/lib/utils";

/** File picker + list of files to send with the email. */
export default function ComposeAttachments({
	files,
	onAdd,
	onRemove,
	disabled,
}: {
	files: File[];
	onAdd: (files: File[]) => void;
	onRemove: (index: number) => void;
	disabled?: boolean;
}) {
	const inputRef = useRef<HTMLInputElement>(null);

	return (
		<div className="space-y-2">
			<input
				ref={inputRef}
				type="file"
				multiple
				hidden
				onChange={(e) => {
					onAdd(Array.from(e.target.files ?? []));
					e.target.value = "";
				}}
			/>
			<Button
				type="button"
				variant="secondary"
				size="sm"
				icon={<PaperclipIcon size={14} />}
				onClick={() => inputRef.current?.click()}
				disabled={disabled}
			>
				Attach files
			</Button>
			{files.length > 0 && (
				<ul className="flex flex-wrap gap-2">
					{files.map((file, i) => (
						<li
							key={`${file.name}-${i}`}
							className="flex items-center gap-1.5 rounded-md border border-kumo-line bg-kumo-tint px-2 py-1 text-xs text-kumo-default max-w-full"
						>
							<PaperclipIcon size={12} className="shrink-0 text-kumo-subtle" />
							<span className="truncate">{file.name}</span>
							<span className="shrink-0 text-kumo-subtle">{formatBytes(file.size)}</span>
							<button
								type="button"
								onClick={() => onRemove(i)}
								disabled={disabled}
								className="shrink-0 text-kumo-subtle hover:text-kumo-default"
								aria-label={`Remove ${file.name}`}
							>
								<XIcon size={12} />
							</button>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
