{{/* Name and labels shared by every BreakDesk service. */}}
{{- define "breakdesk.name" -}}
{{- .Chart.Name | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "breakdesk.labels" -}}
app.kubernetes.io/name: {{ include "breakdesk.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/part-of: breakdesk
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{- end -}}

{{- define "breakdesk.selectorLabels" -}}
app.kubernetes.io/name: {{ include "breakdesk.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}
