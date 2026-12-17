/**
 * Labelled icon rail ("Icons and text"): a collapsed sidebar whose menu buttons
 * stack the icon over a small caption, Slack-style. Turned on by a
 * `data-rail="labels"` attribute on any ancestor, set only while collapsed.
 *
 * Every class is stacked on `group-data-[collapsible=icon]` so it outranks
 * SidebarMenuButton's own `group-data-[collapsible=icon]:size-8! p-2!` without
 * touching ui/*. The radius is concentric with a rounded-4xl container inset
 * by the group's p-2.
 *
 * Captions stay one line (truncate) so they never wrap while the rail widens,
 * and fade in once it has mostly grown (the panel's flex-grow transition is
 * 200ms); `backwards` only covers the 100ms delay, so they always end visible.
 * On collapse MainSidebar holds `data-rail=labels` for the shrink and adds
 * `data-rail-leaving`, which fades them out first.
 *
 * Icons go 4 <-> 5 in step with the panel (same 200ms ease-in-out as its
 * flex-grow). Growing, Navigation drops the tooltip, which re-mounts the
 * button, so the size has nothing to transition from: a zoom-in-80 (16/20)
 * entrance stands in. Shrinking, leaving pins size-4 and the width
 * transition runs on the still-mounted icon.
 */
export const RAIL_LABEL_BUTTON_CLASS =
  "[[data-rail=labels]_&]:group-data-[collapsible=icon]:h-auto! [[data-rail=labels]_&]:group-data-[collapsible=icon]:w-full! [[data-rail=labels]_&]:group-data-[collapsible=icon]:flex-col [[data-rail=labels]_&]:group-data-[collapsible=icon]:justify-center [[data-rail=labels]_&]:group-data-[collapsible=icon]:gap-1 [[data-rail=labels]_&]:group-data-[collapsible=icon]:px-1! [[data-rail=labels]_&]:group-data-[collapsible=icon]:py-2! [[data-rail=labels]_&]:group-data-[collapsible=icon]:rounded-[calc(var(--radius-4xl)-0.5rem)] [[data-rail=labels]_&]:group-data-[collapsible=icon]:[&_svg]:size-5 [[data-rail=labels]_&]:group-data-[collapsible=icon]:[&_svg]:animate-in [[data-rail=labels]_&]:group-data-[collapsible=icon]:[&_svg]:zoom-in-80 group-data-[collapsible=icon]:[&_svg]:transition-[width,height] group-data-[collapsible=icon]:[&_svg]:duration-200 group-data-[collapsible=icon]:[&_svg]:ease-in-out [[data-rail-leaving]_&]:group-data-[collapsible=icon]:[&_svg]:size-4! [[data-rail=labels]_&]:group-data-[collapsible=icon]:[&>span]:w-full [[data-rail=labels]_&]:group-data-[collapsible=icon]:[&>span]:text-center [[data-rail=labels]_&]:group-data-[collapsible=icon]:[&>span]:text-[11px] [[data-rail=labels]_&]:group-data-[collapsible=icon]:[&>span]:leading-tight [[data-rail=labels]_&]:group-data-[collapsible=icon]:[&>span]:truncate [[data-rail=labels]_&]:group-data-[collapsible=icon]:[&>span]:animate-in [[data-rail=labels]_&]:group-data-[collapsible=icon]:[&>span]:fade-in [[data-rail=labels]_&]:group-data-[collapsible=icon]:[&>span]:delay-100 [[data-rail=labels]_&]:group-data-[collapsible=icon]:[&>span]:duration-150 [[data-rail=labels]_&]:group-data-[collapsible=icon]:[&>span]:fill-mode-backwards [[data-rail-leaving]_&]:group-data-[collapsible=icon]:[&>span]:opacity-0 [[data-rail-leaving]_&]:group-data-[collapsible=icon]:[&>span]:transition-opacity [[data-rail-leaving]_&]:group-data-[collapsible=icon]:[&>span]:duration-100! [[data-rail-leaving]_&]:group-data-[collapsible=icon]:[&>span]:delay-0!"
