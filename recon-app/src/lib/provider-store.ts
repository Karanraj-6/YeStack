import { create } from "zustand";
import type { ProviderSelection } from "@/lib/llm/provider";

type ProviderState = {
  selection: ProviderSelection | null;
  setSelection: (selection: ProviderSelection) => void;
  clearSelection: () => void;
};

// Deliberately memory-only: provider credentials are never written to browser storage.
export const useProviderStore = create<ProviderState>((set) => ({
  selection: null,
  setSelection: (selection) => set({ selection }),
  clearSelection: () => set({ selection: null }),
}));
