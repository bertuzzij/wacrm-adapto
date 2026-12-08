export type CallDirection = 'inbound' | 'outbound'
export type CallType = 'voice' | 'video'

export type CallStatus =
  | 'ringing'
  | 'dialing'
  | 'active'
  | 'on_hold'
  | 'reconnecting'
  | 'ended'
  | 'missed'
  | 'rejected'
  | 'auto_rejected'
  | 'failed'

export interface CallVideoState {
  peerVideo?: boolean
  localVideo?: boolean
  upgradeIncoming?: boolean
  upgradeOutgoing?: boolean
  peerOrientation?: number
}

export interface CallMetadata {
  peerMute?: boolean
  peerHand?: boolean
  silenced?: boolean
  reloadSafe?: boolean
  graceSeconds?: number
  videoState?: CallVideoState
  autoRejectReason?: 'manual_force' | 'outside_hours'
  autoReplied?: boolean
  source?: string
  [key: string]: unknown
}

export interface WhatsAppCallRecord {
  id: string
  account_id: string
  conversation_id: string | null
  contact_id: string | null
  astra_session_id: string
  astra_call_id: string
  direction: CallDirection
  call_type: CallType
  peer_phone: string
  peer_name: string | null
  status: CallStatus
  handled_by_user_id: string | null
  started_at: string
  answered_at: string | null
  ended_at: string | null
  duration_seconds: number | null
  end_reason: string | null
  recording_storage_path: string | null
  recording_mime_type: string | null
  recording_duration_seconds: number | null
  metadata: CallMetadata
  created_at: string
  updated_at: string
}

export interface AstraCallListItem {
  sessionId?: string
  session?: string
  id?: string
  callId?: string
  owner?: string
  status?: string
  peer?: string
  phone?: string
  name?: string
  video?: boolean
  held?: boolean
  direction?: string
  startedAt?: number | string
}
