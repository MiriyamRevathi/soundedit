from django.urls import path
import views

urlpatterns = [
    path("api/health", views.health_check),
    path("api/version", views.version_info),
    path("api/projects", views.projects_collection),
    path("api/projects/<str:project_id>", views.project_detail),
    path("api/projects/<str:project_id>/audio/<str:filename>", views.stream_audio),
]
