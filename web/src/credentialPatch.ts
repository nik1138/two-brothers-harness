export interface CredentialDraft {
  apiKey: string
  clearApiKey: boolean
}

export interface CredentialPatch {
  api_key?: string
  clear_api_key?: true
}

export function credentialPatchOf(draft: CredentialDraft): CredentialPatch {
  const replacement = draft.apiKey.trim() !== ''
  if (draft.clearApiKey && replacement) {
    throw new TypeError('api_key and clear_api_key cannot be used together')
  }
  if (draft.clearApiKey) return { clear_api_key: true }
  if (replacement) return { api_key: draft.apiKey }
  return {}
}
