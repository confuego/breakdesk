{{/*
Default-deny for this service, then allow only the callers listed in
networkPolicy.allowFrom (a list of app.kubernetes.io/name values).
This is how "the UI can't reach the OMS directly" is enforced.
*/}}
{{- define "breakdesk.networkpolicy" -}}
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: {{ include "breakdesk.name" . }}
  labels: {{- include "breakdesk.labels" . | nindent 4 }}
spec:
  podSelector:
    matchLabels: {{- include "breakdesk.selectorLabels" . | nindent 6 }}
  policyTypes: [Ingress]
  ingress:
    {{- range (.Values.networkPolicy.allowFrom | default list) }}
    - from:
        - podSelector:
            matchLabels:
              app.kubernetes.io/name: {{ . }}
      ports:
        - port: http
    {{- end }}
{{- end -}}
