{{- define "wpa.image" -}}
{{- if .Values.image.digest -}}
{{ .Values.image.repository }}@{{ .Values.image.digest }}
{{- else -}}
{{ .Values.image.repository }}:{{ default .Chart.AppVersion .Values.image.tag }}
{{- end -}}
{{- end -}}

{{- /* The leaderboard recorder's image: its own digest when set, so it can be deployed or
updated without restarting the shards and the encoder. */ -}}
{{- define "wpa.leaderboardsImage" -}}
{{- if .Values.leaderboards.digest -}}
{{ .Values.image.repository }}@{{ .Values.leaderboards.digest }}
{{- else -}}
{{ include "wpa.image" . }}
{{- end -}}
{{- end -}}

{{- /* The ranking publisher's image: its own digest when set, or the recorder's. */ -}}
{{- define "wpa.rankingsImage" -}}
{{- if .Values.rankings.digest -}}
{{ .Values.image.repository }}@{{ .Values.rankings.digest }}
{{- else -}}
{{ include "wpa.leaderboardsImage" . }}
{{- end -}}
{{- end -}}

{{- /* The encoder's config, encoder.toml in the ConfigMap. The encoder's pods hash it alone,
so a change to the shards' config doesn't restart the encoder. */ -}}
{{- define "wpa.encoderToml" -}}
every         = {{ .Values.publish.every | quote }}
encode_every  = {{ .Values.publish.encodeEvery | quote }}
max_revisions = {{ .Values.publish.maxRevisions | int64 }}
timelapse     = "/encoder/timelapse"
bucket        = {{ .Values.publish.bucket | quote }}
endpoint      = {{ required "publish.endpoint is required" .Values.publish.endpoint | quote }}
{{- range $k := until (int .Values.shards) }}

[[shards]]
index     = {{ $k }}
store     = "/shards/{{ $k }}/store"
timelapse = "/shards/{{ $k }}/timelapse"
{{- end }}
{{- end -}}

{{- define "wpa.r2env" -}}
- name: R2_ACCESS_KEY_ID
  valueFrom:
    secretKeyRef: { name: {{ .Values.publish.existingSecret }}, key: R2_ACCESS_KEY_ID }
- name: R2_SECRET_ACCESS_KEY
  valueFrom:
    secretKeyRef: { name: {{ .Values.publish.existingSecret }}, key: R2_SECRET_ACCESS_KEY }
{{- end -}}

{{- define "wpa.restricted" -}}
allowPrivilegeEscalation: false
capabilities:
  drop: [ALL]
{{- end -}}
