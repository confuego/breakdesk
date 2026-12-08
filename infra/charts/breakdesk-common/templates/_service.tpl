{{- define "breakdesk.service" -}}
apiVersion: v1
kind: Service
metadata:
  name: {{ include "breakdesk.name" . }}
  labels: {{- include "breakdesk.labels" . | nindent 4 }}
spec:
  selector: {{- include "breakdesk.selectorLabels" . | nindent 4 }}
  ports:
    - name: http
      port: {{ .Values.port }}
      targetPort: http
{{- end -}}
