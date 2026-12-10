{{- define "wpa.image" -}}
{{- if .Values.image.digest -}}
{{ .Values.image.repository }}@{{ .Values.image.digest }}
{{- else -}}
{{ .Values.image.repository }}:{{ default .Chart.AppVersion .Values.image.tag }}
{{- end -}}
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
