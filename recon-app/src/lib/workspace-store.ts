import { create } from "zustand";

export type WorkspacePanel = "connections" | "policies" | "provider" | null;

type WorkspaceState = {
  activeConversationId: string | null;
  panel: WorkspacePanel;
  setActiveConversationId: (id: string | null) => void;
  setPanel: (panel: WorkspacePanel) => void;
};

export const useWorkspaceStore = create<WorkspaceState>((set) => ({
  activeConversationId: null,
  panel: null,
  setActiveConversationId: (activeConversationId) => set({ activeConversationId }),
  setPanel: (panel) => set({ panel }),
}));
