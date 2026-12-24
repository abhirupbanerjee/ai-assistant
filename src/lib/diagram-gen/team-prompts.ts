// Shared by the generator and the client-side prompt editor.
export const teamPrompts = {
  swimlane: `Show a process across owners. Start with swimlane-beta {DIRECTION}.
Use one top-level subgraph per responsible team, e.g. subgraph ops[Operations], and close each with end.
Declare every step once in its owner lane as A[Action] or B{Decision?}. After all lanes write A --> B and one edge per outcome, e.g. B -->|Yes| C. Preserve return paths. Avoid nested lanes and invented roles.`,
  kanban: `Show a snapshot of tasks by status. Start with kanban on its own line.
Use statusId[Column name] at one indentation level. Indent each taskId[Task name] two more spaces. Give each column and task a unique ID. No edges.
Preserve each supplied task state. Only add supplied metadata, e.g. @{ assigned: 'Alex', priority: 'High', ticket: OPS-42 }. Valid priorities are Very High, High, Low and Very Low. Keep other priorities in the task text.`,
};
